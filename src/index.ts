/**
 * 上下文档位 · Host(v0.2)——插件面与装配。
 *
 * 模型:档位持有一份「组 / server / 工具」三级状态表(各层都可取 force),应用时解析成每个工具的三态:
 *   注入(on) / 延迟(defer) / 隐藏(off)
 *
 * - 隐藏:`agent.ctx.tools.restrict({ deny })`,不发 schema、也调不到。
 * - 延迟:不删除工具,只在系统提示装配时把它的 description 换成一句功能摘要、
 *   parameters 只剥说明文本、保留每个参数的类型;完整定义由 `tool_search` 以工具结果的形式追加进历史。
 *   tools 数组在整个会话里保持不变,因此前缀缓存不会被加载动作打断。
 *
 * 根会话按会话记录/工作区默认套用;显式指派的子代理(见 host/profiles-service.ts)例外,
 * 按指派档位套用。已开始的根会话只有在用户确认切换档位时才会重算。
 *
 * 结构:基线层(baseline)、常量/状态/解析(host/constants|state|tools)、
 * 状态存取(state-store)、会话工具(sessions)、档位应用(profiles)、环境事实
 * (environment)、目录(catalog)、HTTP 路由(routes)各占一个模块;本文件只做装配。
 */
import { randomUUID } from 'node:crypto'

import { BASELINE_SECTION_NAME, baselineSections, type BaselineFlags } from './baseline.ts'
import { createBaselineRuntime } from './host/baseline-runtime.ts'
import { decideNewChannels } from './host/channel-decisions.ts'
import { CHANNELS, LEADING_CONTEXT_KINDS, OFF, PERSONA_SECTION, PERSONA_SUFFIX_SECTION } from './host/constants.ts'
import { createEnvironmentRuntime } from './host/environment.ts'
import { createForkInheritance } from './host/fork-inherit.ts'
import { createInjectedMessages } from './host/injected.ts'
import { createReadInstructionTracker, pruneInstructionMessages } from './host/instructions.ts'
import { AUTO_CONTINUE_SOURCE, AUTO_CONTINUE_TEXT, createMaxTokensContinuation } from './host/max-tokens-continue.ts'
import { mcpServerNames } from './host/mcp-servers.ts'
import { createProfileRuntime } from './host/profiles.ts'
import { createProfilesService } from './host/profiles-service.ts'
import { ROUTES, createRoutes } from './host/routes.ts'
import { createSessionKit } from './host/sessions.ts'
import { createSourceIndex } from './host/sources.ts'
import { repairToolArgumentStream, type ToolArgumentChunk } from './host/tool-args-repair.ts'
import { createSectionSources } from './host/section-sources.ts'
import { effectiveAssignmentOf, lastUsedFor, messageOf, recordedProfileIdOf, recordSession, validProfileIdOf } from './host/state.ts'
import { createStateStore } from './host/state-store.ts'
import { createTranslationRuntime } from './host/translations.ts'
import { effectiveState, hiddenCompanionSection, serverOf } from './host/tools.ts'
import { PRESENT_TOOL_NAME, withFormatOnlyFileReferences } from './host/file-references.ts'
import { hasPrefixMembers, isCompanionSectionName } from './tool-guides.ts'
import type { AgentContext, AgentLike, HostContext } from './types.ts'

export const name = 'session-context-config'
export const inject = ['agents', 'tools', 'systemPrompt']

/** 人设段(前缀+后缀)与附加规则段由专用开关控制,不参与 profile.sections 的通配过滤。 */
const PROTECTED_SECTION_NAMES = new Set<string>([PERSONA_SECTION, PERSONA_SUFFIX_SECTION, ...Object.values(BASELINE_SECTION_NAME)])

/** 前移白名单的集合形态:每个 pre-step 都要查,不在过滤器里重建。 */
const LEADING_CONTEXT_SET = new Set(LEADING_CONTEXT_KINDS)

/** 宿主的 `skill` 工具名:工具结果去重只认这一个名字。 */
const SKILL_TOOL_NAME = 'skill'

/** 命中重复时替换进工具结果的正文:提示模型参考上文,不再重复整份技能正文。 */
const SKILL_ALREADY_LOADED = 'The full body of this skill is already in the visible conversation (injected earlier). Refer to that block instead of sending it again; request it only if it is no longer visible.'

export function apply(ctx: HostContext): void {
  /** 诊断:进程内环形缓冲 + console.warn。 */
  const diagnostics: Array<{ at: string; source: string; message: string }> = []
  const note = (source: string, error: unknown): void => {
    diagnostics.unshift({ at: new Date().toISOString(), source, message: messageOf(error) })
    diagnostics.length = Math.min(diagnostics.length, 20)
    console.warn(`[session-context-config] ${source}: ${messageOf(error)}`)
  }

  // 来源拦截必须最先装:本插件装载后注册的工具才能被捕获(见 host/sources.ts)。
  const sources = createSourceIndex(ctx, note)
  // 段来源:同一套栈解析,用来发现「工具提供方注册了正文段、但没登记成配套段」的漏项。
  const sectionSources = createSectionSources(ctx, sources, note)
  const store = createStateStore(note)
  const kit = createSessionKit(ctx, note)
  // 已读工作区指令去重:记录模型整份读过的文件与可见内容指纹(见 host/instructions.ts)。
  // 记账范围是根会话与已指派或继承档位的子代理。
  const readInstructions = createReadInstructionTracker(
    kit,
    note,
    (agent) => kit.isRootAgent(agent) || profileOf(agent) !== null,
  )
  // 输出截断后自动续轮:按会话记连续超长次数(档位开关 autoContinueOnMaxTokens)。
  const autoContinue = createMaxTokensContinuation()
  const profiles = createProfileRuntime(ctx, store, kit, note)
  // fork 认亲:宿主不写来源会话 id,只能按继承前缀的日志指纹反查(见 host/fork-inherit.ts)。
  const forkInheritance = createForkInheritance({
    ctx,
    kit,
    recordedProfile: (sessionId) => profiles.applied.get(sessionId)?.profileId ?? store.state.sessions[sessionId] ?? null,
    recordedIds: () => Object.keys(store.state.sessions),
    note,
  })
  const baseline = createBaselineRuntime(ctx, store, kit, profiles, note)
  const environment = createEnvironmentRuntime(ctx, kit, note)
  const translations = createTranslationRuntime(ctx, note)
  // 自动发现的注入消息清单:通道白名单之外的内容(第三方插件/未来版本)也能在面板里看到。
  const injected = createInjectedMessages()
  const routes = createRoutes({ ctx, store, kit, profiles, sources, sectionSources, translations, injected, note, diagnostics })

  store.load()

  // 全局 baseline 段只作兜底:每个 agent 在 baseline-runtime 里注册同名 scoped 段,
  // 按所属根会话的档位取值并遮住这里;只有注册失败/拿不到 agent 时才回落到顶层 baseline。
  const baselineSectionDisposers: Array<() => void> = []
  for (const section of baselineSections((): BaselineFlags => store.state.baseline)) {
    try {
      baselineSectionDisposers.push(ctx.systemPrompt.section(section) as () => void)
    } catch (error) {
      note('baseline section', error)
    }
  }

  // webServer 是宿主补挂的服务:插件启动时它可能还没就绪,必须用 inject 等它出现。
  ctx.inject(['webServer'], (sctx) => {
    try {
      const web = sctx.get('webServer') as { register?: (route: { kind: string; path: string; handler: unknown }) => unknown } | undefined
      if (!web?.register) {
        note('webServer', new Error('webServer 没有 register'))
        return
      }
      const disposers = [
        web.register({ kind: 'exact', path: ROUTES.STATE, handler: routes.handleState }),
        web.register({ kind: 'exact', path: ROUTES.SESSION, handler: routes.handleSession }),
        web.register({ kind: 'exact', path: ROUTES.PREVIEW, handler: routes.handlePreview }),
        web.register({ kind: 'exact', path: ROUTES.ASSEMBLE, handler: routes.handleAssemble }),
        web.register({ kind: 'exact', path: ROUTES.TRANSLATE, handler: routes.handleTranslate }),
      ] as Array<() => void>
      sctx.effect(
        () => () => {
          for (const dispose of disposers) {
            try {
              dispose()
            } catch (error) {
              note('route dispose', error)
            }
          }
        },
        'session-context-config: routes',
      )
    } catch (error) {
      note('webServer', error)
    }
  })

  /** 沿 parentSession 找所属根会话当前档位与 live AppliedEntry 引用（供继承判变，避免保存无关配置打断前缀缓存）。 */
  function rootProfileAndEntry(agent: AgentLike) {
    const rootId = kit.rootSessionIdOf(agent)
    if (!rootId) return { profile: null, rootEntry: null }
    const applied = profiles.applied.get(rootId)
    const appliedId = validProfileIdOf(store.state.profiles, applied?.profileId)
    const profileId = appliedId ?? recordedProfileIdOf(store.state, rootId)
    const profile = profileId ? profiles.profileById(profileId) : null
    return { profile, rootEntry: appliedId && applied ? applied : null }
  }

  /**
   * 同步未指派子代理的继承状态（仅在 agent/created、reapply、release 回调与 turn/start 调用）。
   * 绝不写入 assignments / sessions / 工作区默认值；继承路径无 await，保证先于 ToolStep.capture 完成。
   */
  async function syncChild(agent: AgentLike, fromTurnStart = false): Promise<void> {
    const id = kit.sessionIdOf(agent)
    if (!id) return
    const entry = profiles.applied.get(id)
    const assigned = assignedProfileIdOf(id)
    if (assigned) {
      // turn/start 不重复接管显式指派（由 assign 串行队列独占，避免并发撞车）。
      if (fromTurnStart) return
      if (entry?.agent === agent && !entry.inherited && entry.profileId === assigned) return
      ensureChannelFilter(agent)
      await profiles.applyTo(agent, assigned)
      return
    }
    const { profile: source, rootEntry } = rootProfileAndEntry(agent)
    if (!source?.inheritSubagents) {
      if (entry?.agent === agent) profiles.release(agent)
      releaseChannelFilter(agent)
      return
    }
    const sameRoot = entry?.agent === agent
      && entry.inherited !== undefined
      && (rootEntry ? entry.inherited.rootEntry === rootEntry : entry.profileId === source.id)
    if (sameRoot) return
    ensureChannelFilter(agent)
    // 子代理保留预设人设，applyTo 不进入异步独占探测，同步更新 applied 与工具视图。
    await profiles.applyTo(agent, { inherit: source, rootEntry })
  }

  ctx.on('agent/created', async (...args: never[]) => {
    try {
      const payload = args[0] as { agent?: AgentLike } | undefined
      const agent = payload?.agent as AgentLike
      environment.applyEnvironment(agent)
      // 子代理也要注册:七段按所属根会话的档位取值,没有 scoped 段就落到全局兜底。
      baseline.apply(agent)
      if (!kit.isRootAgent(agent)) {
        await syncChild(agent)
        return
      }
      ensureChannelFilter(agent)
      const sessionId = kit.sessionIdOf(agent)
      if (!sessionId) return
      const recorded = store.state.sessions[sessionId]
      if (recorded) {
        await profiles.applyTo(agent, recorded)
        return
      }
      if (!kit.isBlank(agent)) {
        // 不是新会话:fork 先按继承前缀找回来源会话的档位(见 host/fork-inherit.ts);
        // 不是 fork、或来源已不可读时显式记成「不处理」——留空会让客户端回落到
        // lastUsedId 冒充它的档位(实测 fork 后 chip 写着「完整」,而该会话一条延迟
        // 占位都没有)。记录之后 UI 直接标「未套用」,由用户自己点一下切换。
        const inherited = await forkInheritance.inheritedProfile(agent)
        // 来源记录的档位可能已经被删掉(用户删了自定义档位):认不出这个 id 就按
        // 「不处理」——记一个不存在的档位会让 applyTo 给出空 plan,而 UI 却显示那个名字。
        const profileId = inherited === null
          ? 'none'
          : inherited === 'none' || profiles.profileById(inherited) !== null ? inherited : 'none'
        await profiles.applyTo(agent, profileId)
        recordSession(store.state, sessionId, profileId)
        store.persistSoon()
        return
      }
      // 新会话的默认档位按会话工作区取:该工作区没有记录时按「不处理」起步,
      // 不回落其它工作区的 lastUsedId(那会把在别的工作区选的档位带过来)。
      const initial = lastUsedFor(store.state, kit.cwdOf(agent))
      await profiles.applyTo(agent, initial)
      recordSession(store.state, sessionId, initial)
      store.persistSoon()
    } catch (error) {
      note('agent/created', error)
    }
  })

  ctx.on('agent/disposed', (...args: never[]) => {
    const payload = args[0] as { agent?: AgentLike } | undefined
    const agent = payload?.agent as AgentLike
    // 只释放运行时套用与通道过滤器;持久指派(assignments)保留,同 id resume 时 agent/created
    // 会重新套用。持久指派只由服务的 release() 或 LRU 淘汰清除。
    releaseChannelFilter(agent)
    baseline.release(agent)
    environment.releaseEnvironment(agent)
    const sessionId = kit.sessionIdOf(agent)
    const current = sessionId ? profiles.applied.get(sessionId) : undefined
    // 若同一 sessionId 已被新 agent 接管，跳过旧 agent 的清理，避免误清活跃状态。
    if (current && current.agent !== agent) return
    profiles.release(agent)
    if (sessionId) {
      readInstructions.release(sessionId)
      autoContinue.release(sessionId)
    }
  })

  // 工具表变化只做增量刷新(不走 applyTo):整份 release→重注册会让当前 step 的准入集
  // 失效,该 step 内所有延迟工具都会报 unknown tool(见 host/profiles.ts 的 refresh)。
  let changeTimer: ReturnType<typeof setTimeout> | null = null
  ctx.on('tools/change', () => {
    if (profiles.isApplying) return
    if (changeTimer) clearTimeout(changeTimer)
    changeTimer = setTimeout(() => {
      changeTimer = null
      for (const entry of [...profiles.applied.values()]) {
        if (!entry.agent || entry.profileId === 'none') continue
        try {
          profiles.refresh(entry.agent)
        } catch (error) {
          note('tools/change', error)
        }
      }
    }, 300)
  })

  // 已读工作区指令去重(档位开关 dedupeReadInstructions,默认关):read 的结果只在
  // 工具执行后出现,pre-step 看不到,所以先按 tools/result 记录「整份读取的可见内容指纹」。
  ctx.on('tools/result', (...args: never[]) => {
    readInstructions.observe(args[0], args[1])
  })

  /* 通道拦截 */

  /**
   * 该 agent 当前归属的档位(通道过滤、注入去重、参数引号修复与装配共用):
   * 自动继承子代理直接返回 derived effective；其余 applied 的有效值优先,坏值跳过;
   * 根会话回落 `sessions` 记录,显式指派子代理回落有效指派。
   */
  function profileOf(agent: AgentLike) {
    const sessionId = kit.sessionIdOf(agent)
    if (!sessionId) return null
    const entry = profiles.applied.get(sessionId)
    if (entry?.agent === agent && entry.inherited) return entry.inherited.effective
    const appliedId = validProfileIdOf(store.state.profiles, entry?.profileId)
    const profileId = appliedId ?? (kit.isRootAgent(agent)
      ? recordedProfileIdOf(store.state, sessionId)
      : effectiveAssignmentOf(store.state, sessionId))
    if (!profileId) return null
    return profiles.profileById(profileId)
  }

  /** 该会话的有效显式指派(共享解析:去空白、键安全、档位仍存在)。 */
  function assignedProfileIdOf(sessionId: string | null): string | null {
    return effectiveAssignmentOf(store.state, sessionId)
  }

  /**
   * 工具调用参数「闭合双引号错位」自动修复(档位开关 repairToolArgumentQuotes,默认关)。
   *
   * 落点是 llm/stream waterfall:DeepSeek Messages 在 block-end 带原始参数、随后校验抛错,
   * pi-ai 对出错调用不发 block-end、只在 tool-call-delta 里累积原始参数并在 finish 报错;
   * 这里在宿主校验之前改写 chunk。按 options.sessionId 找回 live agent 再走 profileOf
   * (根会话与显式指派的子代理按各自档位;未指派子代理不介入),拿不到档位就原样放行。
   */
  const llmStream = ((...args: never[]) => {
    const options = args[0] as { sessionId?: unknown } | undefined
    const next = args[1] as (() => AsyncIterable<ToolArgumentChunk>) | undefined
    if (typeof next !== 'function') return options
    let enabled = false
    try {
      const sessionId = typeof options?.sessionId === 'string' ? options.sessionId : null
      const agent = kit.agentFor(sessionId)
      const profile = agent ? profileOf(agent) : null
      enabled = profile?.repairToolArgumentQuotes === true
    } catch (error) {
      note('tool argument repair', error)
    }
    return enabled ? repairToolArgumentStream(next()) : next()
  }) as unknown as (...args: never[]) => unknown
  // global:true 与 llm/stream 其它监听器同口径:流式请求跨作用域派发。
  ctx.on('llm/stream', llmStream, { global: true })

  /**
   * 输出 token 上限截断后的自动续轮(档位开关 autoContinueOnMaxTokens,默认关)。
   *
   * 落点是 session/event 的 turn/end:轮次提交后才回调、fire-and-forget,此时同步
   * followup 排进下一轮,不会被本轮收尾吞掉。事件不带 agent/sessionId,按 session.id
   * 从 agents registry 找 agent(与 goal-round-driver / claude-code-mods 同款),并校验
   * agent 仍绑定该 session。只作用于套了本档位的根会话,子代理(含显式指派的子代理)不续轮。
   * 连续次数与清零交给纯模块 host/max-tokens-continue.ts:连续 3 次超长就停。
   * 已有排队的下一轮输入(用户或别的插件先发的消息)时不追加:那一轮会接着跑。
   */
  ctx.on('session/event', (...args: never[]) => {
    try {
      const session = args[0] as { id?: unknown } | undefined
      const event = args[1] as { type?: unknown; data?: { reason?: { kind?: unknown } } } | undefined
      if (!session || (event?.type !== 'turn/end' && event?.type !== 'turn/start')) return
      const sessionId = typeof session.id === 'string' ? session.id : null
      if (!sessionId) return
      const registry = ctx.agents as typeof ctx.agents & {
        get?: (id: string) => (AgentLike & { session?: unknown; followup?: (message: unknown) => void }) | undefined
      }
      const agent = registry.get?.(sessionId)
      // agent.session 与事件的 session 必须是同一个对象,避免 sessionId 撞车时续错会话。
      if (!agent || agent.session !== session) return
      if (!kit.isRootAgent(agent)) {
        // turn/end 时工具作用域仍完整（agent/disposed 前已销毁）；子代理绝不触发自动续轮。
        if (event.type === 'turn/end') routes.captureChild(agent)
        if (event.type === 'turn/start' && !assignedProfileIdOf(sessionId)) {
          void syncChild(agent, true).catch((error) => note('turn/start child', error))
        }
        return
      }
      if (event.type !== 'turn/end') return
      const profile = profileOf(agent)
      if ((profile as { autoContinueOnMaxTokens?: unknown } | null)?.autoContinueOnMaxTokens !== true) {
        // 开关关闭或该会话没套档位:清掉可能残留的连续计数,下次开启从头算。
        autoContinue.release(sessionId)
        return
      }
      const decision = autoContinue.observe(sessionId, event.data?.reason?.kind)
      if (!decision.continue || typeof agent.followup !== 'function') return
      // 排队输入优先:轮次结束时已有下一轮输入(用户先发的消息、别的插件排的轮次)就不插队,
      // 追加「继续」只会在那一轮后面多出一句没头没尾的指令。本次超长照常计入连续次数。
      const queued = agent.inbox?.nextTurn
      if (Array.isArray(queued) && queued.length > 0) return
      agent.followup({
        id: randomUUID(),
        role: 'user',
        content: [{ type: 'text', text: AUTO_CONTINUE_TEXT }],
        source: { kind: AUTO_CONTINUE_SOURCE },
      })
    } catch (error) {
      note('auto continue', error)
    }
  })

  /** 档位只记录关掉的上下文;缺省=注入。 */
  function disabledContexts(profile: ReturnType<typeof profileOf>): Set<string> {
    const disabled = new Set<string>()
    for (const [name, enabled] of Object.entries(profile?.contexts ?? {})) {
      if (enabled === false) disabled.add(name)
    }
    return disabled
  }

  /** 档位只记录关掉的系统段;缺省=包含。受保护段由人设/附加规则开关单独控制。
   *  配套段(`tool:*`、`mcp:<server>`、`team:policy` 这类)都强绑定其来源状态,**不接受**
   *  `sections` 单独控制:隐藏逻辑统一由 host/tools.ts 的 hiddenCompanionSection 按工具/
   *  组/server/工具族终态推导,状态里的残留也忽略。 */
  function disabledSections(profile: ReturnType<typeof profileOf>): Set<string> {
    const disabled = new Set<string>()
    for (const [name, enabled] of Object.entries(profile?.sections ?? {})) {
      if (enabled === false && !PROTECTED_SECTION_NAMES.has(name) && !isCompanionSectionName(name)) {
        disabled.add(name)
      }
    }
    return disabled
  }

  // 全局过滤器与 agent 作用域过滤器会各看一遍同一批消息,按对象身份去重,避免计数翻倍。
  const observedMessages = new WeakSet<object>()

  /** 消息里的文本块;技能注入只有一块,工具结果也可能带正文。 */
  const textBlocks = kit.messageTexts

  const channelFilter = (async (...args: never[]) => {
    const payload = args[0] as { agent?: AgentLike; signal?: AbortSignal | undefined }
    const next = args[1] as () => Promise<{ kind?: unknown; messages: Array<{ role?: unknown; source?: { kind?: unknown }; content?: unknown }> }>
    const decision = await next()
    if (decision.kind === 'reject' || payload.signal?.aborted || !payload.agent) return decision
    // 自动继承的子代理仅按派生 channels 过滤，绝不把任务消息或自动决策写回根档位。
    const discover = kit.isRootAgent(payload.agent) || assignedProfileIdOf(kit.sessionIdOf(payload.agent)) !== null
    const profile = profileOf(payload.agent)
    if (!discover && !profile) return decision
    // 过滤前先记账:被关掉的通道也要能在面板清单里看到内容,否则用户不知道自己
    // 挡掉了什么。
    if (discover && Array.isArray(decision.messages)) {
      const fresh = decision.messages.filter((message) => {
        if (!message || typeof message !== 'object') return false
        if (observedMessages.has(message)) return false
        observedMessages.add(message)
        return true
      })
      injected.observe(fresh, profile?.id ?? 'none')
    }
    // 「新发现的类型默认拦截」(档位开关 autoBlockNewChannels):第一次见到某个 source.kind
    // 就按策略当场决策——拦截记 off、放行记 on。决策写进 channels 之后就是配置,策略再改
    // 也不回改它;本次请求按返回的决策立即过滤(判据见 host/channel-decisions.ts)。
    if (discover && profile) {
      const decisions = decideNewChannels(decision.messages, profile)
      // 立即落盘:本次请求已经按新决策过滤,重启后不能又把它当成「新类型」重新决策一遍。
      if (decisions.length > 0) store.persistNow()
    }
    const blocked = new Set<unknown>()
    const channels = (profile as { channels?: Record<string, string> } | null)?.channels ?? {}
    // 已知两条通道的键是界面 id,映射到 source.kind;其余键本身就是 source.kind,
    // 这样第三方插件注入的消息也能被档位关掉。
    for (const channel of CHANNELS) {
      if (channels[channel.id] === OFF) blocked.add(channel.source)
    }
    const knownIds = new Set(CHANNELS.map((channel) => channel.id))
    for (const [kind, state] of Object.entries(channels)) {
      if (state === OFF && !knownIds.has(kind)) blocked.add(kind)
    }
    let messages = blocked.size === 0
      ? decision.messages
      : decision.messages.filter((message) => !blocked.has(message?.source?.kind))
    // 技能注入去重(档位开关,默认注入):injectDuplicateSkills=false 时,同正文已在可见
    // 历史里就跳过这次注入。判据是正文逐字相等——skill 工具结果与手势注入共用
    // renderSkillContent,同一技能就是同一串文本。
    const injectDuplicates = (profile as { injectDuplicateSkills?: unknown } | null)?.injectDuplicateSkills !== false
    if (!injectDuplicates && messages.some((message) => message?.source?.kind === 'skill-invocation')) {
      const visible = kit.visibleTexts(payload.agent)
      if (visible) {
        messages = messages.filter((message) => message?.source?.kind !== 'skill-invocation'
          || !textBlocks(message).some((text) => visible.has(text)))
      }
    }
    // 已读工作区指令去重(档位开关,默认关):宿主的 agent-instructions 在文件触碰后
    // 会把同一份 AGENTS.md 再注入一次;模型已用 read 整份读过(含长行截断与上限前段)时,
    // 同内容的 `Additional instructions from:` 直接剔除。只删这一种——文件改动后的
    // Updated 与删除通知仍要进入上下文。判据是 read 可见内容指纹,不是只看路径
    // (见 host/instructions.ts)。
    if ((profile as { dedupeReadInstructions?: unknown } | null)?.dedupeReadInstructions === true) {
      try {
        messages = pruneInstructionMessages(messages, payload.agent as AgentLike, readInstructions, kit)
      } catch (error) {
        note('read instruction dedupe', error)
      }
    }
    // 发送顺序(档位开关,默认关闭 = 保持宿主顺序):只前移「起始上下文」块——工作区
    // 指令/运行时快照/技能目录,它们跨会话内容稳定,前移后能落进共享前缀。时间采样、
    // 用户消息、`/技能名` 注入的技能正文(skill-invocation)与运行期通知保持宿主顺序:
    // 宿主刻意把技能正文放在所有注入之后、贴着模型回答;白名单之外不猜。
    // 这里改的是落盘到 surface 的顺序(steer/追加都按数组顺序提交),不改历史。
    if ((profile as { injectedFirst?: unknown } | null)?.injectedFirst === true && messages.length > 1) {
      // 按 LEADING_CONTEXT_KINDS 的固定优先级分桶再拼(全局指令 → 技能目录 → 运行时快照),
      // 同类内保持宿主给的相对顺序;宿主自己的先后取决于插件注册次序,不跟它。
      const buckets = new Map<string, typeof messages>()
      const rest: typeof messages = []
      for (const message of messages) {
        const kind = message?.source?.kind
        if (typeof kind === 'string' && LEADING_CONTEXT_SET.has(kind)) {
          const bucket = buckets.get(kind)
          if (bucket) bucket.push(message)
          else buckets.set(kind, [message])
        } else rest.push(message)
      }
      const leading = LEADING_CONTEXT_KINDS.flatMap((kind) => buckets.get(kind) ?? [])
      // 没有用户消息的批次(工具续跑)不前移:没有「用户消息在后」可换,顺序保持原样。
      if (leading.length > 0 && rest.some((message) => message?.source?.kind === 'user')) {
        messages = [...leading, ...rest]
      }
    }
    return messages === decision.messages ? decision : { ...decision, messages }
  }) as unknown as (...args: never[]) => unknown

  /**
   * 按 agent 注册通道过滤器。
   *
   * time-context 属于 agent preset,在会话创建时挂载,且用 prepend 追加时间消息;
   * 它晚于本插件的全局注册,所以会排到全局过滤器**前面**,全局过滤器就看不到它
   * 刚追加的消息(实测:关掉时间采样仍会漏进一条 time-context user 消息)。
   * agent/created 时预设插件已挂载完毕,此时再 prepend 注册一次,过滤器才真正
   * 落在链头。注册进 agent 自己的作用域,随 agent 释放;插件卸载时由 teardown
   * 统一撤销。
   */
  const channelFilters = new Map<string, { agent: object; dispose: () => void }>()

  function ensureChannelFilter(agent: AgentLike | undefined | null): void {
    const sessionId = kit.sessionIdOf(agent)
    if (!sessionId || !agent) return
    const existing = channelFilters.get(sessionId)
    // 同一 sessionId 可能换 agent(空白会话重组合):旧监听器随旧 agent 释放,这里补新的。
    if (existing && existing.agent === agent) return
    if (existing) releaseChannelFilter(existing.agent as AgentLike)
    const agentCtx = agent.ctx as (AgentContext & {
      on?: (name: string, listener: (...args: never[]) => unknown, options?: { prepend?: boolean }) => unknown
    }) | null | undefined
    if (typeof agentCtx?.on !== 'function') return
    try {
      // 原样经 ctx 调用(不解构方法),否则丢 this。
      const dispose = agentCtx.on('agent/pre-step', channelFilter, { prepend: true })
      if (typeof dispose === 'function') channelFilters.set(sessionId, { agent, dispose: dispose as () => void })
    } catch (error) {
      note('channel filter', error)
    }
  }

  function releaseChannelFilter(agent: AgentLike | undefined | null): void {
    const sessionId = kit.sessionIdOf(agent)
    if (!sessionId) return
    const existing = channelFilters.get(sessionId)
    // 旧 agent 的 disposed 迟到时,不要撤掉同 sessionId 新 agent 的过滤器。
    if (!existing || (agent && existing.agent !== agent)) return
    channelFilters.delete(sessionId)
    try {
      existing.dispose()
    } catch (error) {
      note('channel filter dispose', error)
    }
  }

  /**
   * 对外档位服务(协议 v1):消费方(如 dsh-workspace-mods 的 session_spawn)按需 `ctx.get` 接入。
   * 通道过滤器的注册/撤销复用上面同一个闭包,不复制第二份逻辑(见 host/profiles-service.ts)。
   */
  const profilesService = createProfilesService({
    store,
    profiles,
    kit,
    ensureChannelFilter,
    releaseChannelFilter,
    onReleased: (agent) => {
      void syncChild(agent).catch((error) => note('release child', error))
    },
  })
  if (typeof ctx.provide === 'function') {
    ctx.provide('sessionContextProfiles', profilesService)
  } else {
    // 老宿主/测试桩没有 provide 时只留诊断:服务缺失由消费方按可选服务降级。
    note('sessionContextProfiles', new Error('宿主 ctx 没有 provide,档位服务未注册'))
  }

  // 兜底:拿不到 agent.ctx.on 的宿主仍靠全局过滤器(代价是对预设里 prepend 的
  // time-context 无效,见 ensureChannelFilter)。
  ctx.on('agent/pre-step', channelFilter, { prepend: true })

  /**
   * `skill` 工具结果去重(档位开关 `dedupeSkillToolResults`,默认关闭)。
   *
   * 落点是 `tools/post-execute`:它在结果落盘前拿到 render 之后的正文,可按 `exec.agent`
   * 所属档位改写。**不能**像延迟占位那样在 agent 作用域重注册同名 `skill`——宿主
   * tool-skill 用「`ctx.tools.get('skill', agent) === 它注册的定义`」判断技能工具是否可见,
   * 同名遮蔽会让技能目录整条不再发布(已发布过的还会被替换成空目录)。
   *
   * 判定与用户手势注入共用 `kit.visibleTexts`(deriveMessages;压缩后查不到 → 照常给全量)。
   * 拿不到历史、结果已是错误、别的插件已阻断或改写正文时一律不动,宁可重复。
   */
  const skillResultDedupe = (async (...args: never[]) => {
    const exec = args[0] as { name?: unknown; agent?: AgentLike } | undefined
    const result = args[1] as { isError?: unknown; content?: unknown } | undefined
    const next = args[2] as (() => Promise<unknown>) | undefined
    // 先取内层决策:别的插件可能已经阻断或改写这次结果,我们只在「接受且正文没被换掉」时介入。
    const decision = (typeof next === 'function' ? await next() : { kind: 'accept' }) as
      | { kind?: unknown; content?: unknown; value?: unknown }
      | undefined
    if (exec?.name !== SKILL_TOOL_NAME || !result || result.isError === true) return decision
    if (decision?.kind !== 'accept' || decision.value !== undefined) return decision
    const profile = profileOf(exec.agent as AgentLike)
    if ((profile as { dedupeSkillToolResults?: unknown } | null)?.dedupeSkillToolResults !== true) return decision
    try {
      const visible = kit.visibleTexts(exec.agent as AgentLike)
      const content = Array.isArray(decision.content) ? decision.content : result.content
      if (!visible || !Array.isArray(content)) return decision
      const duplicate = content.some((block) => {
        const item = block as { type?: unknown; text?: unknown } | null
        return item?.type === 'text' && typeof item.text === 'string' && visible.has(item.text)
      })
      return duplicate ? { ...decision, content: [{ type: 'text', text: SKILL_ALREADY_LOADED }] } : decision
    } catch (error) {
      // 判定失败退回内层决策:宁可重复,不改坏工具结果。
      note('skill tool dedupe', error)
      return decision
    }
  }) as unknown as (...args: never[]) => unknown

  // 全局注册 + 进入时按档位判定:继承子代理使用 derived effective，未套用子代理返回 null。
  // global:true 与 assemble 过滤器同一套理由——post-execute 按 exec.agent 作用域派发。
  ctx.on('tools/post-execute', skillResultDedupe, { global: true })

  // 按档位逐个处理运行时上下文与系统段。agent 作用域里的同名非 required 空上下文
  // (host/profiles.ts)负责让 refreshContext 不把 required 段补回;工作目录服务
  // 会在 next() 之后写入真实 cwd,所以过滤器必须用 prepend 包在它外面。
  // sections 放在这里而不是注册同名空段:它同时覆盖工具/MCP/其他插件注册的任意段,
  // 且 refreshContext 不会重跑 sections,不需要 shadow 那份兜底。
  // 另有一个关键差异:上下文用「删除」,段用「置空」——宿主对两者的落地语义不同,见下面的注释。
  // sccFullSections 是给面板列目录用的私有旁路:返回未过滤的完整段名单,不改请求路径。
  // ⚠️ global:true 必须带:assemble 走 scopeTarget(按 agent scope 过滤派发),普通
  // 监听器会被 Cordis 的 context filter 挡掉,单测直接调 listener 发现不了。
  ctx.on('system-prompt/assemble', (async (...args: never[]) => {
    const assembly = args[0] as { sections?: Array<{ name?: unknown }>; contexts?: Array<{ name?: unknown }> }
    const context = args[1] as { agent?: AgentLike; sccFullSections?: unknown } | undefined
    const next = args[2] as (() => Promise<{ sections?: Array<{ name?: unknown }>; contexts?: Array<{ name?: unknown }> }>) | undefined
    const result = typeof next === 'function' ? await next() : assembly
    const agent = context?.agent
    if (!agent || !result) return result
    const profile = profileOf(agent)
    // `present` 不可用时,交付物段换成只讲链接格式的正文(逐句裁剪宿主原文);档位开了
    // Windows 路径子开关时两个分支都在末尾追加同一句路径纠正(理由见 host/file-references.ts)。
    // 放在 sccFullSections 早退之前:面板干跑要看到同一份文本。
    const withFiles = withFormatOnlyFileReferences(result, profile !== null && effectiveState(profile, PRESENT_TOOL_NAME) === OFF, {
      windowsPathNote: profile !== null && profile.windowsPathNote !== false,
    })
    if (context?.sccFullSections === true) return withFiles
    const disabledCtx = disabledContexts(profile)
    const disabledSec = disabledSections(profile)
    // 来源隐藏时自动连带其配套段:工具/组隐藏 → tool:* 引导段(复合段走别名组),
    // MCP server 隐藏 → 该 server 的指令段(mcp:<server> / mcp:<server>:tools)。
    const hiddenGuides = new Set<string>()
    if (Array.isArray(withFiles.sections)) {
      // 前缀成员(stagehand_*)要可见工具名;裸 server 名段(linear / notion / tencent-docs)
      // 要宿主 server 名单。只有存在这两类段时才去取,避免每个请求都白跑。
      const needsPrefix = withFiles.sections.some((entry) => hasPrefixMembers(String(entry?.name ?? '')))
      const bareNames = withFiles.sections.some((entry) => {
        const name = String(entry?.name ?? '')
        return name !== '' && !name.includes(':')
      })
      // 名单拿不到(undefined)时前缀成员保守不裁;拿得到就按可见名单判(整族不可见也算隐藏)。
      const toolNames = needsPrefix ? kit.visibleToolNames(agent) : undefined
      const serverNames = bareNames ? mcpServerNames(ctx, note) : undefined
      const sessionId = kit.sessionIdOf(agent)
      const appliedEntry = sessionId ? profiles.applied.get(sessionId) : undefined
      // 降级路径下拦不住的工具(如 tool-exec-host 在位时的 cua_run_code)仍保持注入:
      // 配套段判定必须把它们按开启处理,否则面板显示「工具仍开启」而它的引导段却被撤回。
      const blocked = appliedEntry?.unmodifiable && appliedEntry.unmodifiable.size > 0 ? appliedEntry.unmodifiable : undefined
      // 没有 mcpManager(旧宿主/测试桩)时退回按工具名反查 server。
      if (bareNames && serverNames !== undefined && serverNames.size === 0) {
        for (const name of kit.visibleSchemas(agent).map((schema) => schema.name)) {
          const server = serverOf(name)
          if (server !== null) serverNames.add(server)
        }
      }
      const companionContext = toolNames === undefined && serverNames === undefined && blocked === undefined
        ? undefined
        : { toolNames, serverNames, blocked }
      for (const entry of withFiles.sections) {
        const name = String(entry?.name ?? '')
        if (name && hiddenCompanionSection(profile, name, companionContext)) hiddenGuides.add(name)
      }
      // 裸 server 名段如今是配套段:旧状态里残留的 sections 开关不再生效——面板已把它
      // 渲染成只读行、没有入口改回去,留着这个键就会出现「只读行说会注入、装配却删掉」。
      if (serverNames !== undefined) {
        for (const name of serverNames) disabledSec.delete(name)
      }
    }
    if (disabledCtx.size === 0 && disabledSec.size === 0 && hiddenGuides.size === 0) return withFiles
    let changed = false
    // 条目的完整面(撤回只改 text,退役通知看 retire),比宿主声明的 SectionLike 宽一点。
    let sections: Array<{ name?: unknown; text?: unknown; retire?: unknown }> | undefined = withFiles.sections
    if ((disabledSec.size > 0 || hiddenGuides.size > 0) && Array.isArray(withFiles.sections)) {
      // **撤回语义**:保留条目、把 text 置空,而不是把段从数组里删掉。
      //
      // 宿主把 `system-prompt/assemble` 的返回值读作「本次装配里出现的段」:省略某段 = 维持原状
      // (只写入未提交的新段与正文变化),所以删掉不会撤回已经提交进 system 消息的正文——
      // 已开始的会话中途关段于是完全不生效。空文本才是撤回:宿主按「正文变了」提交一条
      // `The earlier instructions from <段名> no longer apply.`。首次装配时这段本就没提交过,
      // 空文本在 admission 里被跳过,不会平白多一行。
      //
      // 运行时上下文相反:快照是整体 supersede 的,删掉即生效(见下面的 contexts 过滤),
      // 两者不能一起改。
      sections = withFiles.sections.map((entry) => {
        const name = String((entry as { name?: unknown } | null)?.name ?? '')
        if (!disabledSec.has(name) && !hiddenGuides.has(name)) return entry
        const record = entry as { text?: unknown; retire?: unknown } | null
        // 已退役条目的 text 是退役通知本身,置空会把通知抹掉;原本就是空文本的不用动。
        if (record?.retire === true || String(record?.text ?? '').length === 0) return entry
        changed = true
        return { ...(entry as object), text: '' }
      })
    }
    let contexts = withFiles.contexts
    if (disabledCtx.size > 0 && Array.isArray(withFiles.contexts)) {
      contexts = withFiles.contexts.filter((entry) => !disabledCtx.has(String(entry?.name)))
      changed = changed || contexts.length !== withFiles.contexts.length
    }
    return changed ? { ...withFiles, sections, contexts } : withFiles
  }) as unknown as (...args: never[]) => unknown, { prepend: true, global: true })

  // 插件重载后,已有会话的 restriction 会随旧 ctx 一起撤销,这里补一次。
  // applyTo 现在是异步的(预设独占提示词要先干跑装配探测),启动补挂不阻塞 apply:
  // 补挂失败只记诊断,不让一次失败拖垮插件装载。
  for (const agent of ctx.agents.list()) {
    try {
      environment.applyEnvironment(agent)
      baseline.apply(agent)
      if (!kit.isRootAgent(agent)) {
        void syncChild(agent).catch((error) => note('reapply child', error))
        continue
      }
      ensureChannelFilter(agent)
      const sessionId = kit.sessionIdOf(agent)
      const recorded = sessionId ? store.state.sessions[sessionId] : undefined
      if (recorded) {
        void profiles.applyTo(agent, recorded).catch((error) => note('reapply', error))
      }
    } catch (error) {
      note('reapply', error)
    }
  }

  ctx.effect(() => () => {
    for (const entry of channelFilters.values()) {
      try {
        entry.dispose()
      } catch (error) {
        note('channel filter dispose', error)
      }
    }
    channelFilters.clear()
    for (const dispose of baselineSectionDisposers) {
      try {
        dispose()
      } catch (error) {
        note('baseline section dispose', error)
      }
    }
    environment.dispose()
    baseline.dispose()
    translations.dispose()
    sectionSources.dispose()
    sources.dispose()
    routes.flushHistory()
    store.flush()
    profiles.dispose()
    autoContinue.dispose()
    if (changeTimer) clearTimeout(changeTimer)
  }, 'session-context-config: teardown')
}
