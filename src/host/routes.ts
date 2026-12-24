import { createSessionHistory } from './session-history.ts'
import { CHANNELS, DEFAULT_PROFILES, DEFER, OFF, ON, SEARCH_TOOL_NAME, VERSION, type ContextProfile } from './constants.ts'
import { createCatalog } from './catalog.ts'
import { fenceRequest, prepareFence } from './connection-fence.ts'
import { collectInjected, type InjectedChannel, type InjectedMessages } from './injected.ts'
import { effectiveState, groupOf, isDeferredPlaceholder, serverOf, summaryFor, worthDeferring } from './tools.ts'
import { isReservedTool } from '../tool-names.ts'
import { isCompanionSectionName } from '../tool-guides.ts'
import { mcpServerNames } from './mcp-servers.ts'
import { exclusiveFromAssembly, personaIntervention } from './profiles.ts'
import { applyRootProfileRecord } from './profiles-service.ts'
import { lastUsedFor, messageOf, normalizeState, recordLastUsed, recordSession, statePath, type PluginState } from './state.ts'
import type { StateStore } from './state-store.ts'
import type { ProfileRuntime } from './profiles.ts'
import type { SessionKit } from './sessions.ts'
import type { SourceIndex } from './sources.ts'
import type { TranslationRuntime } from './translations.ts'
import type { AgentLike, HostContext, HttpRequest, HttpResponse, RouteHandler } from '../types.ts'

const PACKAGE_NAME = '@jia-tools/dsh-session-context-config'
const ROUTE_STATE = '/session-context-config/api/state'
const ROUTE_SESSION = '/session-context-config/api/session'
const ROUTE_PREVIEW = '/session-context-config/api/preview'
const ROUTE_ASSEMBLE = '/session-context-config/api/assemble'
const ROUTE_TRANSLATE = '/session-context-config/api/translate'

/** 五条 HTTP 路由 + 快照/预览/子代理历史留档(面板与 chip 的全部数据源)。 */
export interface RoutesRuntime {
  captureChild(agent: AgentLike): void
  flushHistory(): void
  snapshot(): Promise<Record<string, unknown>>
  previewFor(agent: AgentLike, profileId: string): Record<string, unknown>
  handleState: RouteHandler
  handleSession: RouteHandler
  handlePreview: RouteHandler
  handleAssemble: RouteHandler
  handleTranslate: RouteHandler
}

interface RoutesDeps {
  ctx: HostContext
  store: StateStore
  kit: SessionKit
  profiles: ProfileRuntime
  sources: SourceIndex
  /** 段来源索引(可选:旧调用点/测试桩没有它时,未登记配套段一栏为空)。 */
  sectionSources?: {
    unbound(): Array<{ section: string; pkg: string }>
    report(): { patched: boolean; captured: number }
  }
  translations: TranslationRuntime
  injected: InjectedMessages
  note: (source: string, error: unknown) => void
  diagnostics: unknown[]
}

/** 面板展示的段/上下文正文;chars 用于排序与体量标签,text 用于 title 全文。 */
interface PromptEntryView {
  name: string
  chars: number
  text: string
}

/** 已知通道的最新一条注入消息(供对应卡片 tooltip),其余 kind 进只读清单。 */
interface ChannelPreview {
  text: string
  chars: number
  truncated: boolean
}

interface PromptCatalog {
  sections: PromptEntryView[]
  contexts: PromptEntryView[]
  /** 按档位分组:面板只展示当前选中档位自己的会话消息,不混并行会话。 */
  channelsByProfile: Record<string, Record<string, ChannelPreview>>
  observedChannelsByProfile: Record<string, InjectedChannel[]>
  /**
   * preset 键 → 该 preset 组合出「独占系统提示词」的段名(`complete: true`)。
   * 键的取法与快照 `live[].preset` 一致(preset 名,拿不到时 `session:<id>`)。
   */
  exclusiveByPreset: Record<string, { section: string }>
}

/** preset 键:拿不到 preset 名时退回会话 id,与 `live[].preset` 同一口径。 */
function presetKeyOf(preset: string | null, sessionId: string | null): string {
  return preset ?? `session:${sessionId ?? ''}`
}

function readBody(request: HttpRequest): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > 1_000_000) {
        reject(new Error('body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

function sendJson(response: HttpResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  response.end(body)
}

export function createRoutes(deps: RoutesDeps): RoutesRuntime {
  const { ctx, store, kit, profiles, sources, sectionSources, translations, injected, note, diagnostics } = deps
  // 预热准入子作用域:0.3.0 的 admit() 读 connection.authentication,首跳前就绪才不回落。
  prepareFence(ctx)
  const catalog = createCatalog(ctx, note, sources, typeof profiles.definitionsForPlan === 'function'
    ? (agent) => profiles.definitionsForPlan(agent)
    : undefined)

  /**
   * 信任栅栏:宿主 webServer 对直接 register 的路由不做任何认证,每个 handler 先过这层
   * (connection 服务的 Host/Origin/浏览器会话检查;拿不到该服务才回退回环 Host)。
   * 判定实现在 `src/host/connection-fence.ts`(生成文件,全仓一份规范源)。
   * @returns true = 放行(`fenceRequest` 的返回值是「已拒绝」,这里取反)。
   */
  function guard(request: HttpRequest, response: HttpResponse): boolean {
    return !fenceRequest(ctx, request, response, note)
  }

  /** 该根会话当前生效的 preset 名;拿不到返回 null(目录去重与 live 列表共用)。 */
  function presetOf(agent: AgentLike): string | null {
    const session = kit.sessionOf(agent)
    if (!session) return null
    try {
      return (ctx.get('agentPresets') as { presetForSession?: (session: unknown) => string | null } | undefined)?.presetForSession?.(session) ?? null
    } catch {
      return null
    }
  }

  /** 档位里关掉的上下文/段数量;目录优先挑限制最少的会话,让影子不要遮住正文。 */
  function disabledCount(agent: AgentLike): number {
    const sessionId = kit.sessionIdOf(agent)
    const profileId = (sessionId ? profiles.applied.get(sessionId)?.profileId : undefined)
      ?? (sessionId ? store.state.sessions[sessionId] : undefined)
      ?? 'none'
    const profile = profileId === 'none' ? null : profiles.profileById?.(profileId) ?? null
    if (!profile) return 0
    return Object.values(profile.contexts ?? {}).filter((value) => value === false).length
      + Object.values(profile.sections ?? {}).filter((value) => value === false).length
  }

  /** 把段/上下文模板按装配变量渲染成最终正文;只用于面板展示,不改请求路径。 */
  function renderText(entry: { text?: unknown; interpolate?: unknown }, variables: Record<string, string | undefined>): string {
    const text = String(entry.text ?? '')
    if (entry.interpolate === false) return text
    return text.replace(/\{\{([a-z][a-z0-9_]*)\}\}/g, (whole: string, name: string) => {
      const value = variables[name]
      return typeof value === 'string' ? value : whole
    })
  }

  /** 根会话实际归属的档位;applied 优先(切档位后立即生效),再回落会话记录。 */
  function profileIdOfAgent(agent: AgentLike): string {
    const sessionId = kit.sessionIdOf(agent)
    const applied = sessionId ? profiles.applied.get(sessionId)?.profileId : undefined
    const recorded = sessionId ? store.state.sessions[sessionId] : undefined
    return applied ?? recorded ?? 'none'
  }

  /**
   * 同一档位下的 live 根会话历史 + 本进程该档位的观察消息。
   * 历史是持久真相:同 kind 的次数跨会话相加、正文取最长的一条;只有被通道开关
   * 过滤掉、历史里没有的 kind 才用进程观察补上。反复读快照不会把计数叠加。
   */
  function observedChannels(agents: AgentLike[], profileId: string): InjectedChannel[] {
    const merged = new Map<string, InjectedChannel>()
    for (const agent of agents) {
      const session = kit.sessionOf(agent) as { deriveMessages?: () => unknown } | null
      if (!session || typeof session.deriveMessages !== 'function') continue
      try {
        for (const entry of collectInjected(session.deriveMessages())) {
          const previous = merged.get(entry.kind)
          if (!previous) {
            merged.set(entry.kind, entry)
            continue
          }
          merged.set(entry.kind, {
            kind: entry.kind,
            count: previous.count + entry.count,
            chars: Math.max(previous.chars, entry.chars),
            text: entry.chars >= previous.chars ? entry.text : previous.text,
            truncated: previous.truncated || entry.truncated,
          })
        }
      } catch (error) {
        note('deriveMessages', error)
      }
    }
    for (const entry of injected.list(profileId)) {
      if (!merged.has(entry.kind)) merged.set(entry.kind, entry)
    }
    return [...merged.values()].sort((left, right) => left.kind.localeCompare(right.kind))
  }

  /**
   * 面板目录:对每个 live 根会话干跑一次装配,按 name 合并段与上下文(空文本被
   * 非空文本覆盖),再按 `source.kind` 汇总注入消息。自动发现只依赖宿主注册面,
   * 不维护插件名单——新版本/第三方插件新增的段、上下文或消息会直接出现在面板里。
   *
   * 为什么要遍历所有根会话:不同 agent preset 组合出不同的插件集合,单个会话只能
   * 看见自己那份;同一段在某个档位被影子遮成空串时,另一个档位可能仍有正文。
   */
  /**
   * 全开基线:不传 scope 的装配只合并全局层——agent 作用域的空影子与覆盖不参与,
   * 被档位关掉的段仍返回原文,面板才能给关闭项报体量。与具体会话无关,整份目录
   * 只跑一次;拿不到(装配出错)就当没有基线,面板退回「当前未出现」。
   *
   * 局限:只含全局注册的段与 global 监听器的加工结果,agent 作用域注册的段
   * (人设覆盖、附加规则、preset 插件自己的段)拿不到——人设与附加规则的体量由
   * 客户端按草稿/常量估算,不依赖这里。
   */
  async function promptBaseline(): Promise<{ sections: Map<string, PromptEntryView>; contexts: Map<string, PromptEntryView> }> {
    const sections = new Map<string, PromptEntryView>()
    const contexts = new Map<string, PromptEntryView>()
    try {
      const assembly = await ctx.systemPrompt.assemble({ sccFullSections: true }) as {
        sections?: unknown[]
        contexts?: unknown[]
        variables?: Record<string, string | undefined>
      }
      const variables = assembly.variables ?? {}
      const collect = (target: Map<string, PromptEntryView>, entries: unknown[] | undefined): void => {
        for (const entry of entries ?? []) {
          const record = entry as { name?: unknown; text?: unknown; interpolate?: unknown }
          const name = String(record.name ?? '')
          if (!name) continue
          const text = renderText(record, variables)
          target.set(name, { name, chars: text.length, text })
        }
      }
      collect(sections, assembly.sections)
      collect(contexts, assembly.contexts)
    } catch (error) {
      note('prompt catalog:baseline', error)
    }
    return { sections, contexts }
  }

  /**
   * 合成实际装配与全开基线:顺序取基线(它就是完整装配顺序),实际装配的非空正文
   * 优先——那才是当前注入的内容;实际为空时不挤掉基线的原文,否则关闭项又没数了。
   */
  function withBaseline(
    baseline: Map<string, PromptEntryView>,
    observed: Map<string, PromptEntryView>,
  ): Map<string, PromptEntryView> {
    const merged = new Map(baseline)
    for (const [name, view] of observed) {
      if (view.chars > 0 || !merged.has(name)) merged.set(name, view)
    }
    return merged
  }

  async function promptCatalog(): Promise<PromptCatalog> {
    const roots = ctx.agents.list().filter((candidate) => kit.isRootAgent(candidate))
    if (roots.length === 0) return { sections: [], contexts: [], channelsByProfile: {}, observedChannelsByProfile: {}, exclusiveByPreset: {} }
    const baseline = await promptBaseline()
    // 目录只需要「每种 preset 一份」:同一 preset 的插件集合相同,多开会话只是重复装配。
    // 选限制最少的那个会话,尽量让被别的档位影子成空串的段/上下文拿到真实正文。
    // 上限 8 份,避免用户开着几十个会话时每次打开面板都跑几十次装配。
    const limited = roots
      .map((agent) => ({ agent, disabled: disabledCount(agent), preset: presetKeyOf(presetOf(agent), kit.sessionIdOf(agent)) }))
      .sort((left, right) => left.disabled - right.disabled)
    const chosen: Array<{ agent: AgentLike; preset: string }> = []
    const presets = new Set<string>()
    for (const entry of limited) {
      if (presets.has(entry.preset)) continue
      presets.add(entry.preset)
      chosen.push({ agent: entry.agent, preset: entry.preset })
      if (chosen.length >= 8) break
    }
    const sections = new Map<string, PromptEntryView>()
    const contexts = new Map<string, PromptEntryView>()
    const exclusiveByPreset: Record<string, { section: string }> = {}
    for (const { agent, preset } of chosen) {
      try {
        const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent, sccFullSections: true }) as {
          sections?: unknown[]
          contexts?: unknown[]
          variables?: Record<string, string | undefined>
        }
        // 独占系统提示词(预设人设的 complete)只在「本插件接管之前」的装配里可见:看到就记进
        // profiles 的探测缓存,已接管的会话下次快照也还能报出它(见 rememberExclusive)。
        // 测试桩与旧运行时可能没有这两个方法,缺了就只报本次干跑看到的。
        const detected = exclusiveFromAssembly(assembly)
        if (typeof profiles.rememberExclusive === 'function') profiles.rememberExclusive(agent, detected)
        const known = typeof profiles.exclusiveOf === 'function' ? profiles.exclusiveOf(agent) : undefined
        const exclusive = known ?? detected
        if (exclusive !== null && exclusive !== undefined) exclusiveByPreset[preset] = { section: exclusive.name }
        const variables = assembly.variables ?? {}
        const merge = (target: Map<string, PromptEntryView>, entries: unknown[] | undefined): void => {
          for (const entry of entries ?? []) {
            const record = entry as { name?: unknown; text?: unknown; interpolate?: unknown }
            const name = String(record.name ?? '')
            if (!name) continue
            const text = renderText(record, variables)
            const view = { name, chars: text.length, text }
            const previous = target.get(name)
            // 先出现的顺序优先;但空影子(关掉的上下文/人设)不能把另一档位的正文挤掉。
            if (!previous || (previous.chars === 0 && view.chars > 0)) target.set(name, view)
          }
        }
        merge(sections, assembly.sections)
        merge(contexts, assembly.contexts)
      } catch (error) {
        note(`prompt catalog:${kit.sessionIdOf(agent) ?? 'unknown'}`, error)
      }
    }
    // 段过滤空文本(没内容就没有行);配套段例外——它们不进 `profile.sections`、不可单独
    // 配置,但**要列出来**:用户看不到就不知道「为什么模型在说某个工具」,也无法判断
    // 该去工具表里关哪一项。面板按 `companion` 标记渲染成只读行 + 绑定明细。
    const sectionRows = [...withBaseline(baseline.sections, sections).values()]
      .filter((entry) => isCompanionSectionName(entry.name) || entry.chars > 0)
      .map((entry) => (isCompanionSectionName(entry.name) ? { ...entry, companion: true } : entry))
    const contextRows = [...withBaseline(baseline.contexts, contexts).values()]
    // 消息按档位分组:每个档位只看使用它的会话。段的并集仍跨 preset(两者目的不同)。
    const groups = new Map<string, AgentLike[]>()
    for (const agent of roots) {
      const profileId = profileIdOfAgent(agent)
      const group = groups.get(profileId)
      if (group) group.push(agent)
      else groups.set(profileId, [agent])
    }
    const observedChannelsByProfile: Record<string, InjectedChannel[]> = {}
    const channelsByProfile: Record<string, Record<string, ChannelPreview>> = {}
    for (const [profileId, group] of groups) {
      const observed = observedChannels(group, profileId)
      observedChannelsByProfile[profileId] = observed
      const channels: Record<string, ChannelPreview> = {}
      for (const channel of CHANNELS) {
        const entry = observed.find((item) => item.kind === channel.source)
        if (entry) channels[channel.id] = { text: entry.text, chars: entry.chars, truncated: entry.truncated }
      }
      channelsByProfile[profileId] = channels
    }
    return { sections: sectionRows, contexts: contextRows, channelsByProfile, observedChannelsByProfile, exclusiveByPreset }
  }

  async function snapshot(): Promise<Record<string, unknown>> {
    const [catalogValue, prompt] = await Promise.all([catalog.buildCatalog(), promptCatalog()])
    const state = store.state
    const live = []
    for (const agent of ctx.agents.list()) {
      if (!kit.isRootAgent(agent)) continue
      const sessionId = kit.sessionIdOf(agent)
      const entry = sessionId ? profiles.applied.get(sessionId) : undefined
      const preset = presetOf(agent)
      const profileId = entry?.profileId ?? (sessionId ? state.sessions[sessionId] : undefined) ?? null
      // 预设独占系统提示词(`complete`)的会话:段开关在那里没有对象,面板要如实提示。
      // 组装顺序:本 preset 的干跑装配(权威) > 该 agent 自己的探测缓存。
      const exclusiveSection = prompt.exclusiveByPreset[presetKeyOf(preset, sessionId)]?.section
        ?? profiles.exclusiveOf?.(agent)?.name
        ?? null
      // takeover = 当前档位已按同名普通段接管了独占提示词(独占语义消失、段开关重新生效)。
      const appliedProfile = profileId !== null && profileId !== 'none' ? profiles.profileById?.(profileId) ?? null : null
      live.push({
        sessionId,
        preset,
        blank: kit.isBlank(agent),
        profileId: entry?.profileId ?? (sessionId ? state.sessions[sessionId] : undefined) ?? null,
        // 档位真的作用在这个会话上才为 true:有 applied 条目、且不是显式的「不处理」。
        applied: entry !== undefined && entry.profileId !== 'none',
        deferred: entry?.plan?.deferred?.size ?? 0,
        hidden: entry?.plan?.hidden?.length ?? 0,
        loaded: profiles.loadedNamesOf(agent).size,
        exclusive: exclusiveSection === null
          ? null
          : { section: exclusiveSection, takeover: appliedProfile !== null && personaIntervention(appliedProfile) },
      })
    }
    const toolState = typeof profiles.toolStateMode === 'function' ? profiles.toolStateMode() : undefined
    const blockedTools = new Set(toolState?.blocked ?? [])
    const markReadonly = (tool: (typeof catalogValue.tools)[number]): (typeof catalogValue.tools)[number] => blockedTools.has(tool.name)
      ? { ...tool, readonly: true, readonlyReason: toolState?.blockedReason ?? tool.readonlyReason }
      : tool
    const tools = catalogValue.tools.map(markReadonly)
    const presets = catalogValue.presets.map((preset) => ({ ...preset, tools: preset.tools.map(markReadonly) }))
    return {
      ok: true,
      version: VERSION,
      profiles: state.profiles,
      // 插件内置预设只作「新建档位」模板,不是已安装 state 的来源;面板悬停下拉
      // 直接读这份当前插件版本的值,选中后复制成 custom-*。
      defaults: DEFAULT_PROFILES,
      lastUsedId: state.lastUsedId,
      lastUsedByWorkspace: state.lastUsedByWorkspace,
      sessions: state.sessions,
      baseline: state.baseline,
      presets,
      defaultPreset: catalogValue.defaultPreset,
      tools,
      groups: catalogValue.groups,
      toolState,
      sections: prompt.sections,
      contexts: prompt.contexts,
      channelsByProfile: prompt.channelsByProfile,
      observedChannelsByProfile: prompt.observedChannelsByProfile,
      live,
      sources: sources.report(),
      // 宿主已配置/已注册的 MCP server 名:面板据此把「裸 server 名段」(linear / notion /
      // tencent-docs)认成只读配套段,判据与 Host 的 hiddenCompanionSection 同源。
      mcpServers: [...mcpServerNames(ctx, note)],
      // 未登记的配套段:注册包也提供工具、但段名不在成员表/豁免表里 → 面板「未登记的配套段」卡。
      unboundSections: sectionSources?.unbound() ?? [],
      // 段来源拦截的自报告:patched 为 false 时上面的清单不可信,面板据此提示「检测未生效」。
      sectionSources: sectionSources?.report(),
      // ask_user_question 改写的可用性(官方参数结构是否仍与基线一致):面板据此禁用控件并提示。
      // 测试桩与旧快照可能没有这个方法,缺失时按「未提供」处理。
      askUser: typeof profiles.askStatus === 'function' ? profiles.askStatus() : undefined,
      diagnostics: diagnostics.slice(0, 8),
      statePath: statePath(),
      clientBundle: (() => {
        try {
          return (ctx.get('clientModules') as { clientPath?: (name: string) => string | null } | undefined)?.clientPath?.(PACKAGE_NAME) ?? null
        } catch {
          return null
        }
      })(),
    }
  }

  function previewFor(agent: AgentLike, profileId: string): Record<string, unknown> {
    const profile = profileId === 'none' ? null : profiles.profileById(profileId)
    const sessionId = kit.sessionIdOf(agent)
    const entry = sessionId ? profiles.applied.get(sessionId) : undefined
    const blocked = new Set(entry?.unmodifiable ?? [])
    // 干跑要的是「本该有哪些工具」:必须读完整表,不能用已经按本插件 restrict 裁过的
    // visibleSchemas——那样 hidden 永远算成空、total 只剩当前可见的那几个(见 definitionsForPlan)。
    const universe = typeof profiles.definitionsForPlan === 'function'
      ? profiles.definitionsForPlan(agent)
      : kit.visibleSchemas(agent)
    // 已经延迟的工具在 agent 作用域里看到的是本插件自己的占位;算值不值得延迟必须拿真定义
    // (与 planFor 同口径),否则占位会再套一层【延迟】而被误判成「不省 token → 直接可见」。
    const originals = typeof profiles.originalsFor === 'function' ? profiles.originalsFor(agent) : undefined
    // tool_search 由 planFor 自动注入/隐藏,不属于档位作用面;干跑清单与 total 都不列它。
    const schemas = universe.filter((schema) => schema.name !== SEARCH_TOOL_NAME)
    if (!profile) {
      return {
        ok: true,
        profileId: 'none',
        total: schemas.length,
        hidden: [],
        deferred: [],
        readonly: schemas.filter((schema) => isReservedTool(schema.name) || blocked.has(schema.name)).map((schema) => schema.name),
        visible: schemas.map((schema) => schema.name),
      }
    }
    const hidden: string[] = []
    const deferred: string[] = []
    const readonly: string[] = []
    const visible: string[] = []
    for (const schema of schemas) {
      // 宿主保留名(PTC 程序入口):档位对它们没有作用面,干跑也不许报成隐藏/延迟
      // (planFor 同样跳过)。它确实一直可见,所以同时进 visible,另单列一份只读清单。
      if (isReservedTool(schema.name)) {
        readonly.push(schema.name)
        visible.push(schema.name)
        continue
      }
      if (blocked.has(schema.name)) {
        readonly.push(schema.name)
        visible.push(schema.name)
        continue
      }
      const stateOfTool = effectiveState(profile as ContextProfile, schema.name)
      if (stateOfTool === OFF) hidden.push(schema.name)
      else if (stateOfTool === DEFER) {
        // 与 planFor 同一条判据:占位省不过标记成本的工具运行时不延迟,干跑也不能报成延迟。
        const raw = originals?.get(schema.name) ?? schema
        const description = typeof raw.description === 'string' ? raw.description : undefined
        const definition = { name: schema.name, description, parameters: raw.parameters }
        if (isDeferredPlaceholder(definition) || worthDeferring(definition, summaryFor(profile as ContextProfile, schema.name, description))) {
          deferred.push(schema.name)
        } else {
          visible.push(schema.name)
        }
      } else visible.push(schema.name)
    }
    return { ok: true, profileId, total: schemas.length, hidden, deferred, readonly, visible }
  }

  const handleState: RouteHandler = async (request, response) => {
    try {
      if (!guard(request, response)) return
      if (request.method === 'GET') return sendJson(response, 200, await snapshot())
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'method not allowed' })
      // POST 只收 application/json(照官方 open-in-app):掐掉 text/plain 简单
      // 请求形式的跨站提交,与 guard 的信任栅栏构成双保险。
      const essence = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (essence !== 'application/json') {
        return sendJson(response, 415, { ok: false, error: 'content-type must be application/json' })
      }
      const parsed = JSON.parse(await readBody(request)) as Partial<PluginState>
      store.state = normalizeState({ ...store.state, ...parsed, version: VERSION })
      store.persistNow()
      for (const agent of ctx.agents.list()) {
        if (!kit.isRootAgent(agent) || !kit.isBlank(agent)) continue
        const sessionId = kit.sessionIdOf(agent)
        if (!sessionId) continue
        // 空白会话按所属工作区取默认档位(与 agent/created 同一口径)。
        const recorded = store.state.sessions[sessionId] ?? lastUsedFor(store.state, kit.cwdOf(agent))
        await profiles.applyTo(agent, recorded)
        recordSession(store.state, sessionId, recorded)
      }
      catalog.invalidate()
      sendJson(response, 200, { ok: true, snapshot: await snapshot() })
    } catch (error) {
      sendJson(response, 400, { ok: false, error: messageOf(error) })
    }
  }

  const history = createSessionHistory(note)

  // 查询与留档共用同一份实际工具状态，不能从根会话当前档位反推历史。
  function liveStatus(agent: AgentLike, sessionId: string) {
    const entry = profiles.applied.get(sessionId)
    // 不回落 lastUsedId:那是「新会话会用的默认档位」,拿它当本会话的档位会把
    // 「本插件没处理这个会话」显示成一个生效中的档位。applied 才是事实来源。
    const recorded = kit.isRootAgent(agent) ? store.state.sessions[sessionId] ?? null : null
    const deferred = entry?.plan?.deferred ?? new Map()
    const hidden = new Set(entry?.plan?.hidden ?? [])
    const unmodifiable = entry?.unmodifiable ?? new Set<string>()
    const toolState = typeof profiles.toolStateMode === 'function' ? profiles.toolStateMode() : undefined
    const loaded = profiles.loadedNamesOf(agent)
    const schemas = kit.visibleSchemas(agent).filter((schema) => schema.name !== SEARCH_TOOL_NAME)
    const tools = schemas.map((schema) => {
      const reserved = isReservedTool(schema.name)
      const locked = !reserved && unmodifiable.has(schema.name)
      return {
        name: schema.name,
        group: groupOf(schema.name),
        server: serverOf(schema.name),
        // 保留名恒为 on:planFor 不会把它放进 hidden/deferred,面板据此渲染只读行;
        // 降级路径拦不住的工具同样不参与计划,实际保持开启并只读说明原因。
        state: reserved || locked ? ON : hidden.has(schema.name) ? OFF : deferred.has(schema.name) ? DEFER : ON,
        readonly: reserved || locked,
        ...(locked ? { readonlyReason: toolState?.blockedReason ?? undefined } : {}),
        loaded: loaded.has(schema.name),
      }
    })
    // 被 restrict 挡掉的名字不在宿主 getAll 的视图里:不补行的话弹层只能报「关闭 0」,
    // 用户看不出 Chat 这类档位到底关掉了什么(实测症状:「开启 31 · 关闭 0」)。
    // 名字与分组用 groupOf / serverOf 现算,不需要 schema;tool_search 不列(同上面那条过滤)。
    const listed = new Set(schemas.map((schema) => schema.name))
    for (const name of hidden) {
      if (listed.has(name) || name === SEARCH_TOOL_NAME) continue
      tools.push({ name, group: groupOf(name), server: serverOf(name), state: OFF, readonly: isReservedTool(name), loaded: false })
    }
    return {
      ok: true,
      sessionId,
      subagent: !kit.isRootAgent(agent),
      inherited: Boolean(entry?.inherited),
      profileId: entry?.profileId ?? recorded,
      profileName: entry?.inherited?.effective.name ?? (entry ? profiles.profileById(entry.profileId)?.name ?? null : null),
      applied: entry !== undefined && entry.profileId !== 'none',
      blank: kit.isBlank(agent),
      tools,
    }
  }

  function captureChild(agent: AgentLike): void {
    const id = kit.sessionIdOf(agent)
    if (!id || kit.isRootAgent(agent)) return
    try {
      history.save(liveStatus(agent, id))
    } catch (error) {
      note('session history', error)
    }
  }

  const handleSession: RouteHandler = async (request, response) => {
    try {
      if (!guard(request, response)) return
      if (request.method === 'GET') {
        const url = new URL(request.url ?? '/', 'http://localhost')
        const sessionId = url.searchParams.get('id') ?? ''
        if (!sessionId) return sendJson(response, 400, { ok: false, error: 'sessionId required' })
        const agent = kit.agentFor(sessionId)
        if (agent) return sendJson(response, 200, liveStatus(agent, sessionId))
        return sendJson(response, 200, history.read(sessionId) ?? {
          ok: true, sessionId, unavailable: true, applied: false, blank: false, profileId: null, tools: [],
        })
      }
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'method not allowed' })
      // POST 只收 application/json(照官方 open-in-app):掐掉 text/plain 简单
      // 请求形式的跨站提交,与 guard 的信任栅栏构成双保险。
      const essence = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (essence !== 'application/json') {
        return sendJson(response, 415, { ok: false, error: 'content-type must be application/json' })
      }
      const parsed = JSON.parse(await readBody(request)) as { sessionId?: unknown; profileId?: unknown }
      const sessionId = String(parsed.sessionId ?? '')
      const profileId = parsed.profileId === 'none' ? 'none' : String(parsed.profileId ?? '')
      if (!sessionId) return sendJson(response, 400, { ok: false, error: 'sessionId required' })
      const agent = kit.agentFor(sessionId)
      // 子代理的档位由显式指派决定:live 非根会话禁止从面板直切,避免写 sessions/
      // recordLastUsed 污染根路径的默认档位,也避免绕过指派覆盖运行时。
      if (!agent && history.read(sessionId)) {
        return sendJson(response, 409, { ok: false, error: '子代理历史快照只读' })
      }
      if (agent && !kit.isRootAgent(agent)) {
        return sendJson(response, 400, { ok: false, error: '子代理会话的档位由显式指派决定，不能直接切换' })
      }
      if (profileId !== 'none' && !profiles.profileById(profileId)) {
        return sendJson(response, 400, { ok: false, error: 'unknown profile' })
      }
      // 记录/持久化/套用与服务的 setRootProfile 共用同一套核心步骤;
      // 面板切换另需记住工作区默认档位(服务方法不改工作区默认)。
      await applyRootProfileRecord(store, profiles, sessionId, profileId, agent, () => {
        // 记住「该会话所在工作区最近选择的档位」:新会话按工作区取默认档位,
        // 一个工作区的选择不再影响其它工作区。拿不到 cwd 时只更新全局兜底。
        recordLastUsed(store.state, kit.cwdOf(agent), profileId)
      })
      sendJson(response, 200, { ok: true, snapshot: await snapshot() })
    } catch (error) {
      sendJson(response, 400, { ok: false, error: messageOf(error) })
    }
  }

  const handlePreview: RouteHandler = async (request, response) => {
    try {
      if (!guard(request, response)) return
      const url = new URL(request.url ?? '/', 'http://localhost')
      const sessionId = url.searchParams.get('id') ?? ''
      const profileId = url.searchParams.get('profile') ?? ''
      const agent = sessionId ? kit.agentFor(sessionId) : ctx.agents.list().find(kit.isRootAgent) ?? null
      if (!agent) return sendJson(response, 404, { ok: false, error: 'no live agent' })
      sendJson(response, 200, previewFor(agent, profileId))
    } catch (error) {
      sendJson(response, 400, { ok: false, error: messageOf(error) })
    }
  }

  /** 干跑一次装配,确认占位真的进入了模型看到的 schema。 */
  const handleAssemble: RouteHandler = async (request, response) => {
    try {
      if (!guard(request, response)) return
      const url = new URL(request.url ?? '/', 'http://localhost')
      const sessionId = url.searchParams.get('id') ?? ''
      const agent = sessionId ? kit.agentFor(sessionId) : ctx.agents.list().find(kit.isRootAgent) ?? null
      if (!agent) return sendJson(response, 404, { ok: false, error: 'no live agent' })
      const assembly = await ctx.systemPrompt.assemble({ agent, scope: agent })
      const variables = (assembly as { variables?: Record<string, string | undefined> }).variables ?? {}
      const tools = (assembly.tools ?? []) as Array<{ name: string; description: string; parameters: unknown }>
      // 段/上下文的名单、体量与正文:面板与验收都靠它确认基线段真的进了装配,而不是
      // 只写在状态里。text 与 /api/state 的目录同源(同一份变量渲染)。
      const sections = ((assembly.sections ?? []) as Array<{ name?: unknown; text?: unknown; interpolate?: unknown }>).map((section) => {
        const text = renderText(section, variables)
        return { name: section.name, chars: text.length, text }
      })
      const contexts = ((assembly.contexts ?? []) as Array<{ name?: unknown; text?: unknown; interpolate?: unknown }>).map((contextEntry) => {
        const text = renderText(contextEntry, variables)
        return { name: contextEntry.name, chars: text.length, text }
      })
      // 请求准入会走 refreshContext;required 上下文被删后会不会补回来,只能在这里复核。
      const refreshed = typeof ctx.systemPrompt.refreshContext === 'function'
        ? ctx.systemPrompt.refreshContext(assembly, { agent, scope: agent })
        : null
      const refreshedContexts = ((refreshed?.contexts ?? []) as Array<{ name?: unknown; text?: unknown; interpolate?: unknown }>).map((contextEntry) => {
        const text = renderText(contextEntry, variables)
        return { name: contextEntry.name, chars: text.length, text }
      })
      const deferred = profiles.planOf(agent)?.plan?.deferred ?? new Map()
      const sample = tools
        .filter((tool) => deferred.has(tool.name))
        .slice(0, 2)
        .map((tool) => ({
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
          chars: JSON.stringify(tool).length,
        }))
      const entry = profiles.planOf(agent)
      const deferredMap = entry?.plan?.deferred ?? new Map()
      const originalChars = [...(entry?.plan?.originals?.values() ?? [])]
        .reduce((sum, original) => sum + JSON.stringify(original).length, 0)
      const placeholderChars = tools
        .filter((tool) => deferredMap.has(tool.name))
        .reduce((sum, tool) => sum + JSON.stringify(tool).length, 0)
      sendJson(response, 200, {
        ok: true,
        count: tools.length,
        deferred: deferred.size,
        totals: { original: originalChars, placeholder: placeholderChars },
        // 预设独占系统提示词时,装配里只剩那一段:面板/验收据此判断「段开关没有对象」。
        exclusive: (exclusiveFromAssembly(assembly) ?? profiles.exclusiveOf?.(agent) ?? null)?.name ?? null,
        sections,
        contexts,
        refreshedContexts,
        sample,
      })
    } catch (error) {
      sendJson(response, 400, { ok: false, error: messageOf(error) })
    }
  }

  /** 按需翻译一段工具描述(仅面板显示用)。命中缓存立即返回;没配默认模型或模型报错时回 ok:false 与原因。 */
  const handleTranslate: RouteHandler = async (request, response) => {
    try {
      if (!guard(request, response)) return
      if (request.method !== 'POST') return sendJson(response, 405, { ok: false, error: 'method not allowed' })
      const essence = String(request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
      if (essence !== 'application/json') {
        return sendJson(response, 415, { ok: false, error: 'content-type must be application/json' })
      }
      const parsed = JSON.parse(await readBody(request)) as { text?: unknown }
      const text = typeof parsed.text === 'string' ? parsed.text : ''
      if (!text.trim()) return sendJson(response, 400, { ok: false, error: 'text required' })
      const cached = translations.lookup(text)
      if (cached !== null) return sendJson(response, 200, { ok: true, zh: cached, cached: true })
      // 不设超时:译文耗时随描述长度与模型档位走,慢的时候要几分钟;失败原因原样回给面板。
      const zh = await translations.translate(text)
      sendJson(response, 200, { ok: true, zh, cached: false })
    } catch (error) {
      sendJson(response, 200, { ok: false, error: messageOf(error) })
    }
  }

  return { captureChild, flushHistory: () => history.flush(), snapshot, previewFor, handleState, handleSession, handlePreview, handleAssemble, handleTranslate }
}

export const ROUTES = { STATE: ROUTE_STATE, SESSION: ROUTE_SESSION, PREVIEW: ROUTE_PREVIEW, ASSEMBLE: ROUTE_ASSEMBLE, TRANSLATE: ROUTE_TRANSLATE } as const
