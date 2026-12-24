/**
 * 对外档位服务 `sessionContextProfiles`(协议 v1)。
 *
 * 消费方(如 dsh-workspace-mods 的 session_spawn/session_create/session_update)不写进静态
 * inject,按需 `ctx.get` 接入:列档位、显式指派/释放子代理档位、设置/清除根会话档位、查询
 * 指派与当前生效档位。根会话档位写 `sessions` 记录(面板路由与 `setRootProfile` 共用同一
 * 核心步骤);`assignments` 只表达「显式指派的子代理按哪个档位运行」。
 *
 * 运行时协作的边界:通道过滤器的注册/撤销(ensureChannelFilter / releaseChannelFilter)由
 * index.ts 注入同一个闭包,这里不复制第二份过滤逻辑;live 子代理的即时套用与撤销都在这里
 * 完成。`assign` 在写 assignments 之前拒绝 live 根会话(冷会话/未创建会话仍可预指派);
 * `setRootProfile` 在写记录之前拒绝 live 非根子代理,对 live 根 Agent 立即 `applyTo` 且不
 * 更新工作区默认档位。`assign` 先登记指派并 persistSoon(防抖落盘),再对 live 子代理
 * `applyTo`——`applyTo` 抛错时**不回滚**指派,把错误原样留给调用方;`setRootProfile` 同理,
 * 已写记录不回滚。持久指派只在 `release()` 或 LRU 淘汰时清除;`agent/disposed` 只释放运行时,
 * 派留给同 id resume 时重新套用。
 *
 * 并发:同一 sessionId 的 live 套用按调用序串行;每次 assign / release / LRU 淘汰都推进
 * 该会话的代次。旧 assign 在 await `applyTo` 期间被取代时,恢复后若已不是当前代次(或
 * 绑定的 agent 已换),就撤销它刚套上的运行时并清掉 applied,不留下僵尸条目。`release`
 * 仍同步清指派并撤当前运行时,不等待队列。
 */
import { OFF, type ContextProfile } from './constants.ts'
import {
  currentProfileIdOf,
  effectiveAssignmentOf,
  normalizeSessionId,
  recordAssignment,
  recordSession,
  releaseAssignment,
  SESSION_ID_LIMIT,
} from './state.ts'
import type { ProfileRuntime } from './profiles.ts'
import type { SessionKit } from './sessions.ts'
import type { StateStore } from './state-store.ts'
import type { AgentLike } from '../types.ts'

/** 档位摘要:面板/消费方展示用,不暴露整份配置。 */
export interface ContextProfileSummary {
  id: string
  name: string
  description: string
  /** 该档位是否关闭工作区指令通道(channels.workspaceInstructions === 'off');不存在的档位不返回摘要。 */
  workspaceInstructionsOff: boolean
}

/** `sessionContextProfiles` 服务契约(协议 v1)。 */
export interface SessionContextProfilesApi {
  readonly protocolVersion: 1
  /** 全部档位摘要(按状态文件 profiles 数组顺序;不含 none)。 */
  listProfiles(): ContextProfileSummary[]
  /**
   * 显式指派某会话使用某档位:写 `assignments`(LRU 有界)并 persistSoon;
   * 目标有 live 且非根 Agent 时注册通道过滤器并 `await applyTo`(错误原样抛给调用方)。
   * 参数为空/非法或目标为 live 根会话时抛 `code=SESSION_CONTEXT_INVALID_ARGS`,
   * 档位不存在抛 `code=SESSION_CONTEXT_UNKNOWN_PROFILE`。
   */
  assign(sessionId: string, profileId: string): Promise<void>
  /**
   * 设置/清除根会话档位(供其它插件按会话显式设置档位):
   * 写根会话 `sessions` 记录(profileId 可为具体档位 id 或 'none')并持久化;
   * 目标有 live 根 Agent 时 `await applyTo`;目标为 live 非根子代理时抛错拒绝;
   * 不更新工作区默认 lastUsed(与面板切换不同)。`applyTo` 抛错原样抛出且记录不回滚。
   */
  setRootProfile(sessionId: string, profileId: string): Promise<void>
  /** 清持久指派并 persistSoon;有 live 非根 Agent 时同步撤销运行时套用(通道过滤器 + 档位应用)。 */
  release(sessionId: string): void
  /** 仅有效显式指派表里的值(档位仍存在),不回退根 `sessions` 记录。 */
  assignmentOf(sessionId: string): string | null
  /** 当前生效档位:applied > 有效 assignments > 根 sessions 记录;空/none/未知档位跳过并回退。 */
  currentProfileOf(sessionId: string): ContextProfileSummary | null
}

export interface ProfilesServiceDeps {
  store: StateStore
  profiles: ProfileRuntime
  kit: SessionKit
  /** 注册某 agent 的通道过滤器(index.ts 闭包,与 agent/created 共用同一份逻辑)。 */
  ensureChannelFilter(agent: AgentLike | undefined | null): void
  /** 撤销某 agent 的通道过滤器(只在该 sessionId 仍由同一 agent 持有时生效)。 */
  releaseChannelFilter(agent: AgentLike | undefined | null): void
  /** release / LRU 淘汰撤销显式指派后触发,供上层同步重评自动继承。 */
  onReleased?(agent: AgentLike): void
}

type ProfilesServiceErrorCode = 'SESSION_CONTEXT_INVALID_ARGS' | 'SESSION_CONTEXT_UNKNOWN_PROFILE'

function serviceError(code: ProfilesServiceErrorCode, message: string): Error {
  const error = new Error(message) as Error & { code: ProfilesServiceErrorCode }
  error.code = code
  return error
}

function summaryOf(profile: ContextProfile): ContextProfileSummary {
  return {
    id: profile.id,
    name: profile.name,
    description: profile.description ?? '',
    workspaceInstructionsOff: profile.channels?.workspaceInstructions === OFF,
  }
}

/**
 * 根会话档位写入的共享核心步骤(面板路由与 `setRootProfile` 共用):
 * 先写 `sessions` 记录(有界 LRU),再排期持久化,最后对 live Agent `await applyTo`。
 * `onRecorded` 在写记录之后、持久化之前执行,供面板路由补 `recordLastUsed`
 * (服务方法不改工作区默认档位,因此不传)。`applyTo` 的错误原样向上抛,已写记录不回滚。
 */
export async function applyRootProfileRecord(
  store: StateStore,
  profiles: ProfileRuntime,
  sessionId: string,
  profileId: string,
  live: AgentLike | null | undefined,
  onRecorded?: () => void,
): Promise<void> {
  recordSession(store.state, sessionId, profileId)
  onRecorded?.()
  store.persistSoon()
  if (live) await profiles.applyTo(live, profileId)
}

/** 代次表只保最近若干会话:与队列共用键,仅在无在途套用的会话上淘汰。 */
const SESSION_GENERATION_LIMIT = 2048

export function createProfilesService(deps: ProfilesServiceDeps): SessionContextProfilesApi {
  const { store, profiles, kit, ensureChannelFilter, releaseChannelFilter, onReleased } = deps
  const generations = new Map<string, number>()
  const queues = new Map<string, Promise<void>>()

  /**
   * 会话代次:assign / release / LRU 淘汰各推进一次。异步套用回来时代次不等,
   * 就说明它已被更新的决定取代,必须撤销自己刚套上的运行时。
   */
  function generationOf(sessionId: string): number {
    return generations.get(sessionId) ?? 0
  }

  function advanceGeneration(sessionId: string): number {
    const next = generationOf(sessionId) + 1
    generations.delete(sessionId)
    generations.set(sessionId, next)
    if (generations.size > SESSION_GENERATION_LIMIT) {
      for (const id of generations.keys()) {
        if (id !== sessionId && !queues.has(id)) {
          generations.delete(id)
          break
        }
      }
    }
    return next
  }

  /** 同一 sessionId 的 live 套用按调用序串行;前一项失败不阻塞后续排队项。 */
  function enqueueApply<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = queues.get(sessionId) ?? Promise.resolve()
    const run = previous.then(task, task)
    const tail = run.then(() => undefined, () => undefined)
    queues.set(sessionId, tail)
    void tail.then(() => {
      if (queues.get(sessionId) === tail) queues.delete(sessionId)
    })
    return run
  }

  /** 该 sessionId 的 live 子代理(根会话返回 null:根会话的档位切换不由本服务动)。 */
  function liveSubagentFor(sessionId: string): AgentLike | null {
    const agent = kit.agentFor(sessionId)
    // 与契约一致:只有明确判定为非根(isRootAgent === false)的 live Agent 才套用/撤销。
    if (!agent || kit.isRootAgent(agent) !== false) return null
    return agent
  }

  /** 本次 assign 是否已被更新的 assign / release / LRU 淘汰或 agent 更替取代。 */
  function isStale(sessionId: string, generation: number, agent: AgentLike): boolean {
    return generationOf(sessionId) !== generation || kit.agentFor(sessionId) !== agent
  }

  /**
   * 撤销被取代的 assign 刚套上的运行时:精确比对 agent/profileId 且排除继承 entry
   * (避免 release 后已恢复的继承运行时被旧 assign 误拆),并在 agent 已更替时清旧通道过滤器。
   */
  function discardStaleApply(sessionId: string, profileId: string, agent: AgentLike): void {
    const entry = profiles.applied.get(sessionId)
    if (entry?.agent === agent && entry.profileId === profileId && !entry.inherited) profiles.release(agent)
    if (kit.agentFor(sessionId) !== agent) releaseChannelFilter(agent)
  }

  /** 串行队列里的一步:开始前已被取代就直接跳过,套用回来后按代次决定是否回收。 */
  async function applyAssignment(sessionId: string, profileId: string, generation: number, agent: AgentLike): Promise<void> {
    if (isStale(sessionId, generation, agent)) return
    ensureChannelFilter(agent)
    try {
      await profiles.applyTo(agent, profileId, { shouldAbort: () => isStale(sessionId, generation, agent) })
    } finally {
      if (isStale(sessionId, generation, agent)) discardStaleApply(sessionId, profileId, agent)
    }
  }

  /** 撤销某会话 live 子代理的运行时套用:通道过滤器与档位应用;环境事实与 baseline 段保留。 */
  function releaseLiveSubagent(sessionId: string): AgentLike | null {
    const agent = liveSubagentFor(sessionId)
    if (!agent) return null
    releaseChannelFilter(agent)
    profiles.release(agent)
    return agent
  }

  function listProfiles(): ContextProfileSummary[] {
    return store.state.profiles
      .filter((profile) => profile.id !== 'none')
      .map(summaryOf)
  }

  function assignmentOf(sessionId: string): string | null {
    return effectiveAssignmentOf(store.state, sessionId)
  }

  function currentProfileOf(sessionId: string): ContextProfileSummary | null {
    const key = normalizeSessionId(sessionId)
    if (!key) return null
    // applied > 有效 assignment > 根 sessions 记录:坏 applied(空串/已删档位)被跳过,
    // 继续按同一判据回退,而不是被 `??` 的坏值截断。
    const profileId = currentProfileIdOf(store.state, key, profiles.applied.get(key)?.profileId)
    if (!profileId) return null
    const profile = profiles.profileById(profileId)
    return profile ? summaryOf(profile) : null
  }

  async function assign(sessionId: string, profileId: string): Promise<void> {
    const session = normalizeSessionId(sessionId)
    const requested = typeof profileId === 'string' ? profileId.trim() : ''
    if (!session || !requested) {
      throw serviceError('SESSION_CONTEXT_INVALID_ARGS', `assign 需要非空 sessionId（不超过 ${SESSION_ID_LIMIT} 字符）与非空 profileId`)
    }
    if (requested === 'none') {
      throw serviceError('SESSION_CONTEXT_UNKNOWN_PROFILE', '档位不存在:none(撤销指派请调用 release)')
    }
    const profile = profiles.profileById(requested)
    if (!profile) {
      throw serviceError('SESSION_CONTEXT_UNKNOWN_PROFILE', `档位不存在:${requested}`)
    }
    const live = kit.agentFor(session)
    // live 根会话的档位由面板与 sessions 记录决定,不能被服务改写;冷/未创建会话仍可预指派。
    if (live && kit.isRootAgent(live) === true) {
      throw serviceError('SESSION_CONTEXT_INVALID_ARGS', '根会话的档位不能通过该服务指派')
    }
    const generation = advanceGeneration(session)
    const evicted = recordAssignment(store.state, session, profile.id)
    store.persistSoon()
    // LRU 淘汰等价释放:被挤掉的会话若还有在途/live 套用,先推进代次再撤销(根会话不动)。
    for (const id of evicted) {
      if (id === session) continue
      advanceGeneration(id)
      const released = releaseLiveSubagent(id)
      if (released) onReleased?.(released)
    }
    if (!live) return
    ensureChannelFilter(live)
    await enqueueApply(session, () => applyAssignment(session, profile.id, generation, live))
  }

  async function setRootProfile(sessionId: string, profileId: string): Promise<void> {
    const session = normalizeSessionId(sessionId)
    if (!session) {
      throw serviceError('SESSION_CONTEXT_INVALID_ARGS', `setRootProfile 需要非空 sessionId（不超过 ${SESSION_ID_LIMIT} 字符）`)
    }
    const requested = typeof profileId === 'string' ? profileId.trim() : ''
    if (!requested) {
      throw serviceError('SESSION_CONTEXT_UNKNOWN_PROFILE', '档位不存在:profileId 必须是非空字符串（清除请用 none）')
    }
    let target: string
    if (requested === 'none') {
      target = 'none'
    } else {
      const profile = profiles.profileById(requested)
      if (!profile) throw serviceError('SESSION_CONTEXT_UNKNOWN_PROFILE', `档位不存在:${requested}`)
      target = profile.id
    }
    const live = kit.agentFor(session)
    // 子代理的档位由 assign/release 管理:在写根会话记录之前拒绝,避免污染根路径。
    if (live && kit.isRootAgent(live) === false) {
      throw serviceError('SESSION_CONTEXT_INVALID_ARGS', '子代理会话的档位必须通过 assign/release 设置')
    }
    await applyRootProfileRecord(store, profiles, session, target, live)
  }

  function release(sessionId: string): void {
    const session = normalizeSessionId(sessionId)
    if (!session) return
    advanceGeneration(session)
    releaseAssignment(store.state, session)
    store.persistSoon()
    // 运行时只撤 live 子代理;根会话不动(其档位由 sessions 记录与面板决定)。
    const released = releaseLiveSubagent(session)
    if (released) onReleased?.(released)
  }

  return {
    protocolVersion: 1,
    listProfiles,
    assign,
    setRootProfile,
    release,
    assignmentOf,
    currentProfileOf,
  }
}
