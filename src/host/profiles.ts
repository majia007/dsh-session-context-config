import { childProfile } from './subagent.ts'
import { ASK_TOOL_NAME, CONTEXT_ORDER_FALLBACK, CONTEXT_ORDER_NAMES, DEFER, OFF, ON, PERSONA_ORDER_NAME, PERSONA_SECTION, PERSONA_SUFFIX_ORDER_NAME, PERSONA_SUFFIX_SECTION, SEARCH_TOOL_NAME, SELF_REGISTERED_CONTEXTS, type ContextProfile } from './constants.ts'
import { createAskShadowRuntime, type AskToolStatus } from './ask-shadow.ts'
import type { StateStore } from './state-store.ts'
import type { SessionKit } from './sessions.ts'
import { effectiveState, isDeferredPlaceholder, placehold, serverOf, summaryFor, groupOf, withPlaceholder, worthDeferring, type ToolDefinitionLike } from './tools.ts'
import { createProfileToolView, type ProfileToolView } from './tool-view.ts'
import { isReservedTool } from '../tool-names.ts'
import { detectShellTool } from './environment-facts.ts'
import type { AgentLike, AgentContext, HostContext, ToolDefinition } from '../types.ts'

/** 一次档位应用的计划:hidden(整体 deny)/ deferred(名→摘要)/ originals(名→完整定义)。 */
export interface ApplyPlan {
  hidden: string[]
  deferred: Map<string, string>
  originals: Map<string, ToolDefinitionLike>
}

/**
 * 预设的独占系统提示词(宿主人设行的 `complete: true`)。
 *
 * 独占段在装配的 waterfall **之后**被宿主恢复成唯一的一段,所以插件注册的人设段会被整段压掉:
 * 用户勾了「覆盖」却什么都没变,是标准的静默失效。接管方式是按**同名**在 agent 作用域注册一份
 * 不带 `complete` 的普通段(就近作用域 + 同名覆盖),正文取用户覆盖文本、没覆盖时照抄预设原文。
 */
export interface ExclusivePrompt {
  /** 独占段名(内置人设行是 `deployment:persona-prefix`)。 */
  name: string
  /** 预设原文(未渲染的模板;插值标记一并保留,接管时按原语义交给宿主)。 */
  text: string
  interpolate: boolean
  order: number
}

/**
 * 档位是否动了人设:关掉任一槽位、或勾了覆盖。
 *
 * 只有动了才需要处理独占段——没动时插件什么都不注册,独占照旧生效(面板提示段开关无对象即可)。
 * 关闭也算「动」:同名的空影子本身就是一次接管,独占语义随之消失,原本被压制的段会全部回来,
 * 这是覆盖的必然结果(见文档 §四),不做补偿。
 */
export function personaIntervention(profile: ContextProfile): boolean {
  return [profile.prompt?.prefix, profile.prompt?.suffix]
    .some((slot) => slot !== undefined && (slot.enabled === false || slot.override === true))
}

/**
 * 从一次干跑装配里读出独占段(宿主把 `complete` 段在装配结果里原样标出)。
 *
 * 一定要用**去掉 complete 之前**的装配结果:一旦本插件注册了接管段,装配里就再也看不到这个标记。
 * @param assembly - `system-prompt.assemble()` 的返回值。
 * @returns 独占段的名称与原文;没有独占段时返回 null。
 */
export function exclusiveFromAssembly(assembly: unknown): ExclusivePrompt | null {
  const sections = (assembly as { sections?: unknown } | null)?.sections
  if (!Array.isArray(sections)) return null
  for (const entry of sections) {
    const record = entry as { name?: unknown; text?: unknown; complete?: unknown; interpolate?: unknown; order?: unknown } | null
    if (record?.complete !== true) continue
    const name = String(record.name ?? '')
    if (!name) continue
    return {
      name,
      text: String(record.text ?? ''),
      interpolate: record.interpolate !== false,
      order: typeof record.order === 'number' ? record.order : 0,
    }
  }
  return null
}

export type ProfileSelection = string | { inherit: ContextProfile; rootEntry?: AppliedEntry | null }

export interface AppliedEntry {
  /** 仅自动继承路径存在:记录源档位、派生视图与当时根会话的 AppliedEntry 引用（面板保存不触发重建）。 */
  inherited?: { source: ContextProfile; effective: ContextProfile; rootEntry: AppliedEntry | null }
  profileId: string
  plan: ApplyPlan
  agent: AgentLike
  /** 延迟占位的按名注册簿:未变化的工具必须沿用同一份注册,宿主的 step admission 按对象身份校验。 */
  deferred: Map<string, DeferredRegistration>
  /** hidden 面的整体 restrict 撤销器;restrict 只影响被 deny 的名字,不改变其它工具的注册身份。 */
  hiddenDispose: (() => void) | null
  /** 宿主视图拦截(新路径);旧路径/降级时为 null。 */
  toolView: ProfileToolView | null
  /** 宿主 `setHosts` 的撤销器(新路径);旧路径为 null。 */
  hostViewDispose: (() => void) | null
  /** 视图派生用的可变配置:刷新时原地更新,保持派生回调与占位缓存的对象身份。 */
  viewState: ToolViewState | null
  /** 降级/旧路径下确认无法拦截的工具名(同作用域 include 等):不进 plan,面板只读并说明原因。 */
  unmodifiable: Set<string>
  /** 本插件自己注册在 agent 作用域的条目(延迟占位、ask 遮蔽);降级探测时不能把它们误判成外部贡献。 */
  ownRegistrations: Set<string>
  dispose(): void
}

/** 一个延迟占位的注册记录;summary 与注册时写入的 description 绑定,增量重算以它为准。 */
interface DeferredRegistration {
  summary: string
  dispose: () => void
}

interface ToolViewState {
  profile: ContextProfile | null
  byName: Map<string, ToolDefinitionLike>
}

export interface ToolStateMode {
  mode: 'host-view' | 'legacy' | 'degraded'
  degraded: boolean
  /** 面板顶部的降级说明;未降级为 null。 */
  reason: string | null
  /** 只读工具行上的原因;没有只读项为 null。 */
  blockedReason: string | null
  /** 降级/旧路径下确认无法延迟或关闭的工具名。 */
  blocked: string[]
}

const TOOL_VIEW_DEGRADED_REASON = '检测到执行主机切换插件（tool-exec-host）已启用，本插件已降级为旧的工具注册方式：由作用域 include 提供的工具（如 CUA 的 cua_run_code）无法延迟或关闭，相关工具行已设为只读。'
const TOOL_VIEW_DEGRADED_BLOCKED = '因启用了执行主机切换（tool-exec-host），工具状态拦截已降级，该工具无法延迟或关闭'
const TOOL_VIEW_LEGACY_BLOCKED = '当前宿主不支持工具视图拦截，且该工具由作用域 include 或本作用域注册提供，无法延迟或关闭'

/** 档位应用运行时:计划计算、按 agent 应用/撤销、tool_search 注册与查询面。 */
export interface ProfileRuntime {
  profileById(id: string): ContextProfile | null
  planFor(profile: ContextProfile, definitions: ToolDefinitionLike[], extraNames?: Iterable<string>, previousOriginals?: Map<string, ToolDefinitionLike>): ApplyPlan
  /** 应用档位。**必须 await**:根/显式指派在动人设时会异步探测独占提示词;继承路径无 await、同步完成。 */
  applyTo(agent: AgentLike, selection: ProfileSelection, options?: { shouldAbort?: () => boolean }): Promise<ApplyPlan>
  /** 工具表变化后的增量刷新:只动新增/消失的延迟工具与 hidden 面,未变化的保持原注册对象。 */
  refresh(agent: AgentLike): void
  /**
   * 档位计划的输入:完整工具表(读前撤掉本插件自己的 restrict,读完装回)。
   * 需要「本该有哪些工具」的地方(刷新、干跑预览)必须走它——`visibleSchemas` 拿到的是
   * 已经按 restrict 裁过的视图,拿去重算会把 hidden 与可见集对调。
   */
  definitionsForPlan(agent: AgentLike): ToolDefinitionLike[]
  release(agent: AgentLike): void
  planOf(agent: AgentLike): { profileId: string; plan: ApplyPlan } | null
  deferredFor(agent: AgentLike): Map<string, string>
  originalsFor(agent: AgentLike): Map<string, ToolDefinitionLike>
  /** 该 agent 已通过 tool_search 取回定义的工具名集合(快照与会话状态用)。 */
  loadedNamesOf(agent: AgentLike): Set<string>
  /** tool_search 工具定义(只在有延迟工具时由 syncToolSearch 注册)。 */
  searchTool: ToolDefinition<SearchResult>
  syncToolSearch(): void
  /** ask_user_question 改写的可用性(参数结构是否仍与基线一致);面板据此禁用控件。 */
  askStatus(): AskToolStatus
  /**
   * 该 agent 的独占提示词探测结果:`undefined` = 还没探测过,`null` = 确认没有独占段。
   * 只有合成装配的路径(快照目录)会主动记,所以两种取值必须分开(见 `rememberExclusive`)。
   */
  exclusiveOf(agent: AgentLike): ExclusivePrompt | null | undefined
  /** 记下快照干跑装配看到的独占段;已有的非空结果不会被 null 覆盖(接管后装配里看不到它)。 */
  rememberExclusive(agent: AgentLike, value: ExclusivePrompt | null): void
  /** 当前工具状态拦截的落地方式与降级信息(面板提示与只读行说明用)。 */
  toolStateMode(): ToolStateMode
  applied: Map<string, AppliedEntry>
  /** 正在执行 applyTo(重入守卫:tools/change 自己触发的变更不再回环处理)。 */
  readonly isApplying: boolean
  dispose(): void
}

interface SearchResult {
  matched: string[]
  definitions: string
  message: string
}

/**
 * 人设文本里可用的占位符:`model` / `provider` 与宿主注册的提示词变量同名;
 * `shell` 是本插件自己加的——宿主只注册了那两个,`{{shell}}` 一旦写进别的段里
 * 会被宿主的严格插值直接拒掉,所以它只在本插件管的人设槽位有效。
 */
const PERSONA_PLACEHOLDER = /\{\{(model|provider|shell)\}\}/g

/** 装配上下文里人设占位符用到的最小面:当前 step 的模型选择,回落 agent 的初始路由(与宿主变量同一套回落);`{{shell}}` 按 agent 的可见工具判定。 */
interface PersonaScope {
  modelSelection?: { provider?: string; model?: string }
  agent?: { options?: { provider?: string; model?: string } } | null
}

/**
 * 展开人设覆盖文本里的占位符。
 *
 * 覆盖段固定按 `interpolate: false` 注册——人设是自由散文,宿主的严格插值会把一个
 * 写错的花括号变成整次装配失败(请求发不出去),代价太大;所以这里只替换认得的
 * `{{model}}` / `{{provider}}` / `{{shell}}`,未知名字与取不到值时原样保留。
 */
function renderPersona(text: string, scope: PersonaScope | undefined, shell: string | undefined): string {
  const model = scope?.modelSelection?.model ?? scope?.agent?.options?.model
  const provider = scope?.modelSelection?.provider ?? scope?.agent?.options?.provider
  return text.replace(PERSONA_PLACEHOLDER, (whole, name: string) => {
    const value = name === 'model' ? model : name === 'provider' ? provider : shell
    return typeof value === 'string' && value.length > 0 ? value : whole
  })
}

/** 没有占位符时保持静态字符串(宿主原样收下);有占位符才注册成每次装配求值的函数。 */
function personaText(text: string, shellOf: (scope?: PersonaScope) => string | undefined): string | ((scope?: PersonaScope) => string) {
  return text.includes('{{') ? (scope) => renderPersona(text, scope, shellOf(scope)) : text
}

export function createProfileRuntime(ctx: HostContext, store: StateStore, kit: SessionKit, note: (source: string, error: unknown) => void): ProfileRuntime {
  const applied = new Map<string, AppliedEntry>()
  const loadedByAgent = new WeakMap<object, Set<string>>()
  /** 独占提示词探测缓存:undefined = 没探测过,null = 确认没有独占段(见 exclusiveOf)。 */
  const exclusiveByAgent = new WeakMap<object, ExclusivePrompt | null>()
  const ask = createAskShadowRuntime(ctx, kit, note)
  let toolSearchDispose: (() => void) | null = null
  let applying = 0
  /** 插件已卸载:teardown 之后迟到的异步应用不得再往已释放的 agent 作用域注册东西。 */
  let disposed = false

  /**
   * 宿主是否装了 `tool-exec-host`(执行主机切换)。它同样占用 `ctx.tools.setHosts()` 的
   * 最近 host 槽位;我们的视图装到 agent 作用域会盖住它的 `resolveHost`,让远端执行失效,
   * 所以检测到它就放弃宿主视图、回退旧的 register/restrict 实现,并在界面说明降级。
   */
  function execHostPresent(): boolean {
    try {
      return ctx.get('toolExecHosts') !== undefined
    } catch {
      return false
    }
  }

  /**
   * 旧路径下探测「本作用域自己的贡献」:临时用 restrict 拒绝全部继承工具后,仍留在可见表里的
   * 名字就是同作用域 include 或 own 注册(例如 CUA 并进 agent 作用域的 `cua_run_code`)。
   * 旧路径的 register 会与它们撞名、restrict 又管不到它们,只能如实记为不可修改。
   * 只在降级模式调用,避免正常路径多一次 restrict/tools-change。
   */
  function probeOwnScopeNames(agentCtx: AgentContext, agent: AgentLike, definitions: ToolDefinitionLike[], ignore?: ReadonlySet<string>): Set<string> {
    const names = definitions
      .map((definition) => definition.name)
      .filter((name): name is string => typeof name === 'string' && name.length > 0 && !isReservedTool(name))
    if (names.length === 0) return new Set()
    let dispose: (() => void) | undefined
    try {
      dispose = agentCtx.tools.restrict({ deny: names }) as (() => void) | undefined
      const visible = kit.visibleSchemas(agent)
      return new Set(visible
        .map((schema) => String(schema?.name ?? ''))
        .filter((name) => name.length > 0 && ignore?.has(name) !== true))
    } catch (error) {
      note('probe tool scope', error)
      return new Set()
    } finally {
      try {
        dispose?.()
      } catch (error) {
        note('probe tool scope dispose', error)
      }
    }
  }

  /** 新路径的视图:同一份 derive 回调在刷新期间保持稳定,未变化的占位才能沿用对象身份。 */
  function createHostView(plan: ApplyPlan, profile: ContextProfile, byName: Map<string, ToolDefinitionLike>): { view: ProfileToolView; state: ToolViewState } {
    const state: ToolViewState = { profile, byName }
    const view = createProfileToolView({
      plan,
      derive: (name, original, summary) => deferredShape(state.profile, state.byName, name, original as ToolDefinitionLike, summary),
      signature: (name) => name === ASK_TOOL_NAME && typeof state.profile?.askUserTimeout === 'number'
        ? `${state.profile.askUserTimeout}|${state.profile.askUserTimeoutMode ?? 'pending'}`
        : '',
    })
    return { view, state }
  }

  /**
   * 旧路径(含 tool-exec-host 降级):agent 作用域 register 占位 + restrict 隐藏。
   * 同作用域 include 的工具既撞不了名也挡不住,如实收进 unmodifiable 并从计划里剔除。
   */
  function applyLegacyToolState(
    agentCtx: AgentContext,
    agent: AgentLike,
    profile: ContextProfile | null,
    definitions: ToolDefinitionLike[],
    extraNames: Iterable<string> | undefined,
    previousOriginals: Map<string, ToolDefinitionLike> | undefined,
    ownRegistrations?: ReadonlySet<string>,
  ): { plan: ApplyPlan; deferred: Map<string, DeferredRegistration>; hiddenDispose: (() => void) | null; unmodifiable: Set<string> } {
    const byName = new Map(definitions.map((definition) => [definition.name, definition]))
    const blocked = new Set<string>()
    if (profile && execHostPresent()) {
      for (const name of probeOwnScopeNames(agentCtx, agent, definitions, ownRegistrations)) blocked.add(name)
    }
    let plan = profile ? planFor(profile, definitions, extraNames, previousOriginals, blocked) : emptyPlan()
    const deferred = new Map<string, DeferredRegistration>()
    if (profile) {
      for (const [toolName, summary] of [...plan.deferred]) {
        const original = byName.get(toolName) ?? previousOriginals?.get(toolName)
        if (!original) {
          plan.deferred.delete(toolName)
          plan.originals.delete(toolName)
          continue
        }
        try {
          deferred.set(toolName, { summary, dispose: registerDeferred(agentCtx, profile, byName, toolName, original, summary) })
        } catch (error) {
          note(`defer:${toolName}`, error)
          blocked.add(toolName)
          plan.deferred.delete(toolName)
          plan.originals.delete(toolName)
        }
      }
      if (blocked.size > 0) {
        // 失败项与探测到的同作用域贡献都从档位面剔除;重算让 tool_search 的自动显隐跟着收敛。
        plan = planFor(profile, definitions, extraNames, previousOriginals, blocked)
        for (const [toolName, record] of [...deferred]) {
          if (plan.deferred.has(toolName)) continue
          deferred.delete(toolName)
          try {
            record.dispose()
          } catch (error) {
            note('defer dispose', error)
          }
        }
      }
    }
    let hiddenDispose: (() => void) | null = null
    if (plan.hidden.length > 0) {
      try {
        hiddenDispose = agentCtx.tools.restrict({ deny: plan.hidden }) as () => void
        // restrict 对同作用域 own 贡献无效(宿主 visible() 里 own 直接覆盖继承层):仍可见的名字
        // 就是挡不住的工具,不能继续报成「已关闭」。
        const visible = new Set(kit.visibleSchemas(agent).map((schema) => String(schema?.name ?? '')))
        const still = plan.hidden.filter((name) => visible.has(name))
        if (still.length > 0) {
          for (const name of still) blocked.add(name)
          plan = profile ? planFor(profile, definitions, extraNames, previousOriginals, blocked) : emptyPlan()
          for (const [toolName, record] of deferred) plan.deferred.set(toolName, record.summary)
        }
      } catch (error) {
        note('restrict', error)
      }
    }
    return { plan, deferred, hiddenDispose, unmodifiable: blocked }
  }

  /**
   * 干跑一次装配,读「该会话的系统提示词是否被预设独占」以及被独占那段的原文。
   *
   * 时机是关键:**必须在注册任何接管段之前探测**——接管一旦生效,装配里就看不到 `complete`
   * 标记了。结果按 agent 缓存(独占来自预设组合,会话内不会变),所以后续切档位不再干跑。
   * 装配失败时返回 null 并留诊断:退化成「没有独占段」(与改造前同一行为),不中断档位应用。
   */
  async function exclusivePrompt(agent: AgentLike): Promise<ExclusivePrompt | null> {
    const key = agent as object
    const cached = exclusiveByAgent.get(key)
    if (cached !== undefined) return cached
    let detected: ExclusivePrompt | null
    try {
      detected = exclusiveFromAssembly(await ctx.systemPrompt.assemble({ agent, scope: agent, sccFullSections: true }))
    } catch (error) {
      note('exclusive prompt', error)
      return null
    }
    exclusiveByAgent.set(key, detected)
    return detected
  }

  function exclusiveOf(agent: AgentLike): ExclusivePrompt | null | undefined {
    return exclusiveByAgent.get(agent as object)
  }

  function rememberExclusive(agent: AgentLike, value: ExclusivePrompt | null): void {
    const current = exclusiveByAgent.get(agent as object)
    // 已经确认有独占段就不再被 null 覆盖:接管之后快照的干跑装配里看不到那个标记。
    if (current !== undefined && (current !== null || value === null)) return
    exclusiveByAgent.set(agent as object, value)
  }

  /**
   * `{{shell}}` 的取值:可见工具里有 pwsh 取 pwsh、有 bash 取 bash;都没有时 undefined(占位符原样留)。
   * 没有 agent 时照常判定——宿主的 schemas() 对无 scope 走 unscoped 视图,面板干跑装配
   * 就是这条路,与真实请求按同一张表展开,预览和实际才一致。
   */
  function shellOf(scope?: PersonaScope): string | undefined {
    return detectShellTool(kit.visibleSchemas(scope?.agent as AgentLike | undefined).map((schema) => schema.name)) ?? undefined
  }

  function profileById(id: string): ContextProfile | null {
    return store.state.profiles.find((profile) => profile.id === id) ?? null
  }

  function planFor(profile: ContextProfile, definitions: ToolDefinitionLike[], extraNames?: Iterable<string>, previousOriginals?: Map<string, ToolDefinitionLike>, blocked?: ReadonlySet<string>): ApplyPlan {
    const byName = new Map(definitions.map((definition) => [definition.name, definition]))
    const names = new Set<string>([...byName.keys()])
    if (extraNames) for (const name of extraNames) names.add(name)
    const hidden: string[] = []
    const deferred = new Map<string, string>()
    const originals = new Map<string, ToolDefinitionLike>()
    for (const name of names) {
      // 宿主保留名(PTC 程序入口)不进档位作用面:它们既不能进 hidden(restrict 会整条抛错,
      // 一次档位应用就此中断),也不能进 deferred(宿主禁止遮蔽)。详见 src/tool-names.ts 的
      // RESERVED_TOOL_NAMES;面板把它们渲染成只读行。
      if (isReservedTool(name)) continue
      // 降级路径下确认拦不住的工具(同作用域 include 等)不进档位作用面:记进 blocked 只会让
      // 面板显示一个实际没生效的 off/defer,按「不可修改」处理并交给界面只读说明。
      if (blocked?.has(name)) continue
      const stateOfTool = effectiveState(profile, name)
      if (stateOfTool === OFF) {
        hidden.push(name)
      } else if (stateOfTool === DEFER) {
        const definition = byName.get(name)
        const summary = summaryFor(profile, name, definition?.description)
        // 占位省不过【延迟】标记成本的工具不值得延迟(小工具的占位反而更长,见 worthDeferring):
        // 档位记录不变,只是落地时不瘦身、直接注入完整定义。
        // definitions 里已经是本插件注册的占位时不重估——拿占位当完整定义算会误判成「不值得」,
        // refresh 会把刚注册好的占位当成消失的工具撤掉。
        if (definition && !isDeferredPlaceholder(definition) && !worthDeferring(definition, summary)) continue
        deferred.set(name, summary)
        // 只记真实定义:extraNames 里被别的 restrict 挡掉的工具没有定义,
        // 塞一份空壳会污染后续 tool_search(之后真定义出现也不再被采纳)。
        const previous = previousOriginals?.get(name)
        if (previous) originals.set(name, previous)
        else if (definition) {
          originals.set(name, {
            name,
            description: definition.description ?? '',
            parameters: definition.parameters ?? { type: 'object', properties: {} },
          })
        }
      }
    }
    // tool_search 是延迟加载的基础设施,不参与档位的组/工具状态:
    // 有其它延迟工具时完整注入(否则会生成一份自指占位),没有时隐藏
    // (否则全局注册会让没有延迟工具的会话看到一个空转的搜索工具)。
    const hasOtherDeferred = [...deferred.keys()].some((name) => name !== SEARCH_TOOL_NAME)
    deferred.delete(SEARCH_TOOL_NAME)
    originals.delete(SEARCH_TOOL_NAME)
    const searchIndex = hidden.indexOf(SEARCH_TOOL_NAME)
    if (searchIndex >= 0) hidden.splice(searchIndex, 1)
    if (names.has(SEARCH_TOOL_NAME) && !hasOtherDeferred) hidden.push(SEARCH_TOOL_NAME)
    return { hidden, deferred, originals }
  }

  /**
   * 继承层(全局 + 预设父作用域)注册的工具名;拿不到工具视图时返回 null。
   *
   * ⚠️ 0.3.0 起宿主**没有** `ctx.tools.view()`:整个 `restrictableNames` 面被移除,只剩内部的
   * `names().restrictable`(checkout 的 `packages/core/tools/src/index.ts`)。这里因此恒返回
   * null,只作为「宿主以后恢复公开面」时的额外名字来源保留——**计划输入绝不能依赖它**:
   * 完整工具表由 `definitionsForPlan` 负责(先撤掉本插件自己的 restrict 再读)。
   */
  function inheritedNames(agent: AgentLike): Set<string> | null {
    const view = (ctx.tools as { view?: (scope: unknown) => { restrictableNames?: Iterable<string> } | undefined }).view
    if (typeof view !== 'function') return null
    try {
      const snapshot = view.call(ctx.tools, agent)
      if (snapshot?.restrictableNames === undefined) return null
      return new Set(snapshot.restrictableNames)
    } catch {
      return null
    }
  }

  /**
   * 读一次「档位计划的输入」:不受本插件 restrict 过滤的完整工具表。
   *
   * ⚠️ 宿主的 `ctx.tools.getAll(scope)` 会按该作用域的 restrict 过滤(`visible()` 里逐层
   * `admits`),而本插件正是用 restrict 隐藏工具。拿着被自己裁过的表重算,hidden 就退化成
   * 「当前可见的那批」:旧 restrict 一撤、新的一建,两个集合整个对调(真机现场:Chat 档位的
   * 会话 chip 报「开启 31 · 关闭 0」,而该会话请求里恰好是另外 18 个工具)。所以读表前先撤掉
   * 自己那份 restrict,读完按 entry 里当前的 plan 原样装回——同步完成,模型看不到中间态。
   */
  function definitionsForPlan(agent: AgentLike): ToolDefinitionLike[] {
    const sessionId = kit.sessionIdOf(agent)
    const entry = sessionId ? applied.get(sessionId) : undefined
    // 新路径的隐藏/占位在宿主视图上:读完整表必须绕过自己的视图,否则重算拿到的是占位与
    // 已隐藏集合,会重演旧路径「撤 restrict 前拿被裁过的表」那类对调。
    if (entry?.toolView) return entry.toolView.bypass(() => kit.definitionsOf(agent))
    const previous = entry?.hiddenDispose ?? null
    if (!entry || previous === null) return kit.definitionsOf(agent)
    // 临时撤掉再装回 restrict 会经宿主 ScopedLayers 同步派发 tools/change;
    // 必须放进重入守卫,否则一次只读的 /api/preview 会触发 300ms 后的全量去抖 refresh。
    applying += 1
    try {
      entry.hiddenDispose = null
      try {
        previous()
      } catch (error) {
        note('restrict dispose', error)
      }
      try {
        return kit.definitionsOf(agent)
      } finally {
        const agentCtx = agent.ctx
        const hidden = entry.plan?.hidden ?? []
        if (agentCtx && hidden.length > 0) {
          try {
            entry.hiddenDispose = agentCtx.tools.restrict({ deny: hidden }) as () => void
          } catch (error) {
            note('restrict', error)
          }
        }
      }
    } finally {
      applying -= 1
    }
  }

  /**
   * 延迟工具的注册定义:默认「原定义 + 占位形态」。
   *
   * `ask_user_question` 在本档位设了等待改写时换成「占位形态 + 改写执行」:延迟省的只是
   * 说明文本与参数说明,执行器不占 token,所以两份能合成一份。分开注册会在同一作用域撞名
   * (占位已经占了那个名字),而跳过改写会让延迟档位里的超时配置永远不生效。
   */
  function deferredShape(profile: ContextProfile | null, byName: Map<string, ToolDefinitionLike>, toolName: string, original: ToolDefinitionLike, summary: string): unknown {
    // 保留原型与属性描述符:宿主视图路径下原定义可能带 getter/原型方法,普通展开会丢掉它们。
    const fallback = withPlaceholder(original as ToolDefinitionLike & object, summary)
    const askTimeout = profile?.askUserTimeout
    if (toolName !== ASK_TOOL_NAME || typeof askTimeout !== 'number') return fallback
    const official = byName.get(toolName)
    if (!official) {
      note('ask shadow', new Error(`${ASK_TOOL_NAME} 的真定义不在当前工具表,延迟占位按原样注册`))
      return fallback
    }
    try {
      return ask.compose(official, askTimeout, { summary, autoAnswer: profile?.askUserTimeoutMode === 'auto' })
    } catch (error) {
      note('ask shadow', error)
      return fallback
    }
  }

  /**
   * 注册一份延迟占位。合并定义被宿主拒绝时退回纯占位——改写可以没有,占位不能丢:
   * 占位没注册上,该工具就会露出完整定义、丢掉【延迟】标记,连「延迟」本身也失效。
   */
  function registerDeferred(agentCtx: AgentContext, profile: ContextProfile | null, byName: Map<string, ToolDefinitionLike>, toolName: string, original: ToolDefinitionLike, summary: string): () => void {
    try {
      return agentCtx.tools.register(deferredShape(profile, byName, toolName, original, summary)) as () => void
    } catch (error) {
      if (toolName !== ASK_TOOL_NAME) throw error
      note(`defer:${toolName}`, error)
      return agentCtx.tools.register({ ...original, ...placehold(original, summary) }) as () => void
    }
  }

  /** 空计划:`applyTo` 在插件卸载后返回它(什么都不注册)。 */
  function emptyPlan(): ApplyPlan {
    return { hidden: [], deferred: new Map<string, string>(), originals: new Map<string, ToolDefinitionLike>() }
  }

  async function applyTo(
    agent: AgentLike,
    selection: ProfileSelection,
    options?: { shouldAbort?: () => boolean },
  ): Promise<ApplyPlan> {
    if (disposed || options?.shouldAbort?.()) return emptyPlan()
    const sessionId = kit.sessionIdOf(agent)
    const previousOriginals = sessionId ? applied.get(sessionId)?.plan?.originals : undefined
    const inherited = typeof selection === 'string'
      ? undefined
      : {
          source: selection.inherit,
          effective: childProfile(selection.inherit),
          rootEntry: selection.rootEntry ?? null,
        }
    const profileId = typeof selection === 'string' ? selection : selection.inherit.id
    const profile = inherited?.effective ?? (profileId === 'none' ? null : profileById(profileId))
    // 继承路径保留预设人设,不进入异步的独占段探测,保证 turn/start 同步完成(先于 ToolStep.capture)。
    const exclusive = !inherited && profile !== null && personaIntervention(profile) ? await exclusivePrompt(agent) : null
    // 探测是这条路径上唯一的 await 点:teardown 或新代次/release 可能正落在这段时间里,回来后必须复核。
    if (disposed || options?.shouldAbort?.()) return emptyPlan()
    // 重入守卫必须先于 release:撤销注册会同步触发 tools/change,守卫之外会白排一次去抖重算。
    applying += 1
    // 注册阶段拿到的资源先声明在 try 外:任一步抛错时由 catch 按注册逆序全部撤销。
    let disposers: Array<() => void> = []
    let deferred = new Map<string, DeferredRegistration>()
    let hiddenDispose: (() => void) | null = null
    let hostViewDispose: (() => void) | null = null
    let plan: ApplyPlan = emptyPlan()
    let createdEntry: AppliedEntry | null = null
    try {
      release(agent, { quiet: true })
      const agentCtx = agent.ctx
      if (!agentCtx) throw new Error('agent 没有可用的 ctx')
      const definitions = kit.definitionsOf(agent)
      const extraNames = inheritedNames(agent) ?? undefined
      const byName = new Map(definitions.map((definition) => [definition.name, definition]))
      let toolView: ProfileToolView | null = null
      let viewState: ToolViewState | null = null
      let unmodifiable = new Set<string>()
      const ownRegistrations = new Set<string>()
      // 宿主有执行宿主视图、且没装 tool-exec-host 时走新路径:视图位于根注册表之上,
      // 连 agent 作用域 include 进来的 cua_run_code 也能一起拦截。tool-exec-host 占着
      // host 槽位时回退旧路径,不覆盖它的 resolveHost(远端执行),并记录降级供面板说明。
      const supportsHostView = typeof (agentCtx.tools as { setHosts?: unknown }).setHosts === 'function'
      if (profile !== null && supportsHostView && !execHostPresent()) {
        const hostPlan = planFor(profile, definitions, extraNames, previousOriginals)
        const created = createHostView(hostPlan, profile, byName)
        try {
          hostViewDispose = agentCtx.tools.setHosts!(created.view.registry) as () => void
          toolView = created.view
          viewState = created.state
          plan = hostPlan
        } catch (error) {
          note('tool view', error)
          hostViewDispose = null
        }
      }
      if (toolView === null) {
        const legacy = applyLegacyToolState(agentCtx, agent, profile, definitions, extraNames, previousOriginals)
        plan = legacy.plan
        deferred = legacy.deferred
        hiddenDispose = legacy.hiddenDispose
        unmodifiable = legacy.unmodifiable
        for (const name of deferred.keys()) ownRegistrations.add(name)
      }

      if (profile) {
        // ask_user_question 的档位改写:在 agent 作用域注册同名工具遮蔽宿主/preset 那份。
        // 延迟档位已在 deferredShape 里并进占位注册,这里只处理工具被注入的档位。
        // 工具在本档位被隐藏、或该会话的工具表里没有它时 register 返回 null(没有可改写的
        // 对象,静默跳过);参数结构与基线不符才抛错——记诊断并跳过(面板同时会禁用该项)。
        const askTimeout = profile.askUserTimeout
        if (typeof askTimeout === 'number' && !plan.deferred.has(ASK_TOOL_NAME)) {
          try {
            const dispose = ask.register(agent, askTimeout, profile.askUserTimeoutMode === 'auto')
            if (typeof dispose === 'function') {
              disposers.push(dispose)
              ownRegistrations.add(ASK_TOOL_NAME)
            }
          } catch (error) {
            note('ask shadow', error)
          }
        }
        // 人设两个固定槽位各自独立(prefix order 0 / suffix order 10200):
        // - enabled=false:该槽位注册空影子 = 不发送;
        // - enabled=true 且 override:用 text(空文本 = 不发送该槽位);
        // - enabled=true 且不覆盖:不注册,沿用部署的 personaPrefix / personaSuffix。
        //
        // **预设独占系统提示词**(人设行的 `complete: true`)时另有一条规则:独占段在 waterfall
        // 之后被恢复成唯一一段,不接管的话插件注册的人设段整段被压掉——「勾了覆盖却没反应」。
        // - 档位没动人设 → 照上面的规则(什么都不注册),独占照旧生效;面板提示段开关无对象。
        // - 档位动了人设 → 接管:按同名注册不带 complete 的普通段。接管对象恰好是某个槽位时,
        //   即使该槽位「沿用部署」也要一并接管(正文照抄预设原文),否则另一个槽位的覆盖仍不生效;
        //   代价是被压制的段全部回来,面板如实提示,不做补偿。
        const personaSlots = [
          { config: profile.prompt?.prefix, name: PERSONA_SECTION, orderName: PERSONA_ORDER_NAME },
          { config: profile.prompt?.suffix, name: PERSONA_SUFFIX_SECTION, orderName: PERSONA_SUFFIX_ORDER_NAME },
        ]
        let tookOver = false
        for (const slot of personaSlots) {
          const config = slot.config
          if (!config) continue
          const enabled = config.enabled !== false
          const takesOver = exclusive !== null && exclusive.name === slot.name
          if (takesOver) tookOver = true
          const overrides = enabled && config.override
          // 不覆盖、不关闭、也不是接管对象的槽位:不注册,沿用部署文本。
          if (!overrides && enabled && !takesOver) continue
          const order = takesOver && exclusive !== null
            ? exclusive.order
            : agentCtx.systemPrompt.getSectionOrder(slot.orderName)
          if (overrides) {
            disposers.push(agentCtx.systemPrompt.section({
              name: slot.name,
              order,
              text: personaText(config.text, shellOf),
              interpolate: false,
            }) as () => void)
            continue
          }
          if (!enabled) {
            // 关掉的槽位:空影子 = 不发送。接管对象被关掉时,独占语义随之消失(见 personaIntervention)。
            disposers.push(agentCtx.systemPrompt.section({ name: slot.name, order, text: '', interpolate: false }) as () => void)
            continue
          }
          // 接管独占段:照抄预设原文、去掉 complete;插值语义沿用预设(模板变量照旧交给宿主)。
          disposers.push(agentCtx.systemPrompt.section({
            name: slot.name,
            order,
            text: exclusive?.text ?? '',
            interpolate: exclusive?.interpolate ?? true,
          }) as () => void)
        }
        // 独占段的段名不在这两个人设槽位里(宿主未来换了独占段的实现):同样按同名接管,
        // 正文照抄预设原文,否则用户的人设覆盖与段开关全部没有对象。
        if (exclusive !== null && !tookOver) {
          disposers.push(agentCtx.systemPrompt.section({
            name: exclusive.name,
            order: exclusive.order,
            text: exclusive.text,
            interpolate: exclusive.interpolate,
          }) as () => void)
        }
        for (const [name, enabled] of Object.entries(profile.contexts ?? {})) {
          if (enabled !== false) continue
          // 本插件自己注册的上下文(环境事实)没有可遮的宿主注册:同一个作用域再注册同名
          // 条目会被宿主直接拒,而它的文本本来就由最外层 system-prompt/assemble 按名字删。
          if (SELF_REGISTERED_CONTEXTS.has(name)) continue
          // 每个被关掉的运行时上下文都在 agent 作用域注册同名非 required 空上下文:
          // required 段(当前工作目录)靠它遮住 required 标志,refreshContext 才不会补回;
          // 可选段靠它保证同样不被补回。真实文本由最外层 system-prompt/assemble 删除。
          try {
            const orderName = CONTEXT_ORDER_NAMES[name]
            const resolved = orderName && typeof agentCtx.systemPrompt.getContextOrder === 'function'
              ? agentCtx.systemPrompt.getContextOrder(orderName)
              : CONTEXT_ORDER_FALLBACK[name] ?? 0
            const order = typeof resolved === 'number' ? resolved : 0
            const dispose = agentCtx.systemPrompt.context({
              name,
              order,
              text: '',
              interpolate: false,
            })
            if (typeof dispose === 'function') disposers.push(dispose as () => void)
          } catch (error) {
            // 失败时保持注入(fail-open):多给一段,不要让装配直接坏掉。
            note(`context:${name}`, error)
          }
        }
      }

      const entry: AppliedEntry = {
        inherited,
        profileId,
        plan,
        agent,
        deferred,
        hiddenDispose,
        toolView,
        hostViewDispose,
        viewState,
        unmodifiable,
        ownRegistrations,
        dispose: () => {
          if (entry.hostViewDispose) {
            try {
              entry.hostViewDispose()
            } catch (error) {
              note('dispose:tool view', error)
            }
            entry.hostViewDispose = null
          }
          entry.toolView = null
          entry.viewState = null
          for (const record of entry.deferred.values()) {
            try {
              record.dispose()
            } catch (error) {
              note('dispose:defer', error)
            }
          }
          entry.deferred.clear()
          if (entry.hiddenDispose) {
            try {
              entry.hiddenDispose()
            } catch (error) {
              note('dispose:restrict', error)
            }
            entry.hiddenDispose = null
          }
          for (const dispose of disposers.reverse()) {
            try {
              dispose()
            } catch (error) {
              note('dispose', error)
            }
          }
        },
      }
      createdEntry = entry
      applied.set(sessionId as string, entry)
      syncToolSearch()
      return plan
    } catch (error) {
      // 注册阶段任一步抛错:按注册逆序撤掉已拿到的段/上下文、restrict、占位与宿主视图,
      // 不写入 applied(否则面板与通道过滤会把半套档位当成已生效),错误原样给调用方。
      if (createdEntry !== null) {
        if (applied.get(sessionId as string) === createdEntry) applied.delete(sessionId as string)
        try {
          createdEntry.dispose()
        } catch (disposeError) {
          note('applyTo dispose', disposeError)
        }
      } else {
        for (const dispose of [...disposers].reverse()) {
          try {
            dispose()
          } catch (disposeError) {
            note('applyTo dispose', disposeError)
          }
        }
        if (hiddenDispose !== null) {
          try {
            hiddenDispose()
          } catch (disposeError) {
            note('applyTo dispose', disposeError)
          }
        }
        for (const record of [...deferred.values()].reverse()) {
          try {
            record.dispose()
          } catch (disposeError) {
            note('applyTo dispose', disposeError)
          }
        }
        if (hostViewDispose !== null) {
          try {
            hostViewDispose()
          } catch (disposeError) {
            note('applyTo dispose', disposeError)
          }
        }
      }
      note('applyTo', error)
      throw error
    } finally {
      applying -= 1
    }
  }

  /** 撤销该 agent 的全部档位注册;外部调用时只撤同一 agent 持有者,quiet 供 applyTo 内部重建使用。 */
  function release(agent: AgentLike, options: { quiet?: boolean } = {}): void {
    const sessionId = kit.sessionIdOf(agent)
    const entry = sessionId ? applied.get(sessionId) : undefined
    if (!entry) return
    if (!options.quiet && entry.agent !== agent) return
    try {
      entry.dispose()
    } catch (error) {
      note('release', error)
    }
    applied.delete(sessionId as string)
    if (!options.quiet) syncToolSearch()
  }

  /**
   * 工具表变化后增量刷新延迟面与隐藏面:未变化的工具沿用原注册对象。
   *
   * 为什么不能整份 release→重注册:宿主的每个 step 有一份按「定义 + 注册」对象身份
   * 比对的准入集,执行时逐名复核当刻的工具表;整份重建会让该 step 内所有延迟工具
   * 立刻报 `unknown tool`(实测:某插件重载触发 tools/change,300ms 去抖落在
   * 下一步,模型按原 schema 调用 plugin_manager / cordis_inspect_query 全部失败,
   * 再下一步自愈)。工具表变化只影响新增/消失的名字,增量 diff 就够了。
   */
  function refresh(agent: AgentLike): void {
    // tools/change 的去抖回调可能在 teardown 之后才到:已卸载就不再往已释放的作用域注册。
    if (disposed) return
    const sessionId = kit.sessionIdOf(agent)
    const entry = sessionId ? applied.get(sessionId) : undefined
    if (!entry) return
    const agentCtx = agent.ctx
    if (!agentCtx) return
    const profile = entry.inherited?.effective ?? (entry.profileId === 'none' ? null : profileById(entry.profileId))
    if (!profile) return
    applying += 1
    try {
      const supportsHostView = typeof (agentCtx.tools as { setHosts?: unknown }).setHosts === 'function'
      const wantsHostView = supportsHostView && !execHostPresent()
      if (entry.toolView !== null) {
        if (wantsHostView) {
          // 仍在宿主视图模式:绕过自己的视图读完整表,只更新计划。派生缓存按原定义 + 摘要 +
          // 附加签名复用,未变化的延迟工具沿用同一份占位对象,当前 step 的准入集不会失效。
          const definitions = entry.toolView.bypass(() => kit.definitionsOf(agent))
          const inherited = inheritedNames(agent)
          const plan = planFor(profile, definitions, inherited ?? undefined, entry.plan.originals)
          if (entry.viewState) {
            entry.viewState.profile = profile
            entry.viewState.byName = new Map(definitions.map((definition) => [definition.name, definition]))
          }
          entry.toolView.updatePlan(plan)
          entry.plan = plan
          syncToolSearch()
          return
        }
        // tool-exec-host 在运行中出现:撤掉宿主视图,恢复完整表后按旧路径重建工具状态。
        try {
          entry.hostViewDispose?.()
        } catch (error) {
          note('tool view dispose', error)
        }
        entry.hostViewDispose = null
        entry.toolView = null
        entry.viewState = null
        entry.deferred = new Map()
        entry.hiddenDispose = null
        entry.unmodifiable = new Set()
        // ownRegistrations 保留 ask 遮蔽等仍在作用域的注册;宿主视图本身不产生 own 注册。
      } else if (wantsHostView) {
        // tool-exec-host 卸载后恢复宿主视图:先撤旧路径的占位/restrict,再装视图。
        for (const [toolName, record] of entry.deferred) {
          try {
            record.dispose()
          } catch (error) {
            note('dispose:defer', error)
          }
          entry.ownRegistrations.delete(toolName)
        }
        entry.deferred.clear()
        if (entry.hiddenDispose) {
          try {
            entry.hiddenDispose()
          } catch (error) {
            note('dispose:restrict', error)
          }
          entry.hiddenDispose = null
        }
        const definitions = kit.definitionsOf(agent)
        const inherited = inheritedNames(agent)
        const plan = planFor(profile, definitions, inherited ?? undefined, entry.plan.originals)
        const created = createHostView(plan, profile, new Map(definitions.map((definition) => [definition.name, definition])))
        try {
          entry.hostViewDispose = agentCtx.tools.setHosts!(created.view.registry) as () => void
          entry.toolView = created.view
          entry.viewState = created.state
          entry.plan = plan
          entry.unmodifiable = new Set()
          syncToolSearch()
          return
        } catch (error) {
          note('tool view', error)
          entry.hostViewDispose = null
          // 视图装不上:继续按旧路径重建(上面已撤掉旧的注册与 restrict)。
        }
      }

      // ——旧路径(含 tool-exec-host 降级)的增量刷新 ——
      // 先把本插件自己的 restrict 撤掉再读表:宿主的 getAll 会按作用域的 restrict 过滤
      // (`visible()`),不撤就只能读到「当前可见的那批」,重算出来的 hidden 于是与它一模一样,
      // 旧 restrict 一撤、新的一建,两个集合整个对调(详见 definitionsForPlan)。
      const previous = entry.hiddenDispose
      entry.hiddenDispose = null
      if (previous !== null) {
        try {
          previous()
        } catch (error) {
          note('restrict dispose', error)
        }
      }
      const definitions = kit.definitionsOf(agent)
      const inherited = inheritedNames(agent)
      const byName = new Map(definitions.map((definition) => [definition.name, definition]))
      const blocked = new Set<string>()
      if (execHostPresent()) {
        for (const name of probeOwnScopeNames(agentCtx, agent, definitions, entry.ownRegistrations)) blocked.add(name)
      }
      let plan = planFor(profile, definitions, inherited ?? undefined, entry.plan.originals, blocked)
      let deferredFailed = false

      // 新增的延迟工具:此刻 definitions 里还是完整定义(尚未被自己的占位遮住)。
      for (const [toolName, summary] of plan.deferred) {
        if (entry.deferred.has(toolName)) continue
        const original = byName.get(toolName)
        if (!original) continue
        try {
          entry.deferred.set(toolName, {
            summary,
            dispose: registerDeferred(agentCtx, profile, byName, toolName, original, summary),
          })
          entry.ownRegistrations.add(toolName)
        } catch (error) {
          note(`defer:${toolName}`, error)
          blocked.add(toolName)
          plan.deferred.delete(toolName)
          plan.originals.delete(toolName)
          deferredFailed = true
        }
      }
      // 消失的延迟工具:只撤它自己,别人的注册身份不动。判据分两种宿主:
      // - 宿主提供继承层名单(旧版 `view().restrictableNames`) → 名单里没有 = 背后实现已卸载;
      // - 0.3.0 没有那个面 → 只能看完整表,而占位本身就在表里(agent 作用域的注册遮着同名工具),
      //   所以「背后实现卸载」这一档分不出来,按「还在」保守处理:宁可留一个仍可执行的占位,
      //   也不要把还在的工具撤掉(见 docs/host-tools-and-catalog.md「延迟占位只能增量刷新」)。
      for (const [toolName, record] of [...entry.deferred]) {
        const backed = inherited === null || inherited.has(toolName)
        if (backed && plan.deferred.has(toolName)) continue
        entry.deferred.delete(toolName)
        entry.ownRegistrations.delete(toolName)
        plan.deferred.delete(toolName)
        if (!backed) plan.originals.delete(toolName)
        try {
          record.dispose()
        } catch (error) {
          note('defer dispose', error)
        }
      }
      if (deferredFailed) {
        // 有延迟工具注册失败(例如旧宿主上的同作用域 include):按 blocked 重算,让
        // tool_search 的自动显隐与 originals 跟着收敛。
        plan = planFor(profile, definitions, inherited ?? undefined, entry.plan.originals, blocked)
      }
      // 摘要以注册簿为准:已延迟工具的 definitions 是占位描述,重算会把【延迟】再套一层。
      for (const [toolName, record] of entry.deferred) plan.deferred.set(toolName, record.summary)

      // restrict 必须按新计划重建:上面为了读到完整表已经把它撤掉,「集合没变就不动」不再成立。
      // restrict 只影响被 deny 的名字、不动其它工具的注册身份,所以重建对 step 准入集无害。
      if (plan.hidden.length > 0) {
        try {
          entry.hiddenDispose = agentCtx.tools.restrict({ deny: plan.hidden }) as () => void
          // restrict 管不到同作用域 own 贡献:仍可见的名字如实记为不可修改并从 hidden 剔除。
          const visible = new Set(kit.visibleSchemas(agent).map((schema) => String(schema?.name ?? '')))
          const still = plan.hidden.filter((name) => visible.has(name))
          if (still.length > 0) {
            for (const name of still) blocked.add(name)
            plan = planFor(profile, definitions, inherited ?? undefined, entry.plan.originals, blocked)
            for (const [toolName, record] of entry.deferred) plan.deferred.set(toolName, record.summary)
          }
        } catch (error) {
          note('restrict', error)
        }
      }
      entry.plan = plan
      entry.unmodifiable = blocked
      syncToolSearch()
    } catch (error) {
      note('refresh', error)
      // 上面为了读表已经撤掉 restrict:重算半路失败时按旧计划装回去(fail-safe),
      // 否则该会话会带着「本该隐藏的工具」继续跑,而面板仍报旧状态。
      if (entry.hiddenDispose === null && entry.plan.hidden.length > 0) {
        try {
          entry.hiddenDispose = agentCtx.tools.restrict({ deny: entry.plan.hidden }) as () => void
        } catch (restoreError) {
          note('restrict', restoreError)
        }
      }
    } finally {
      applying -= 1
    }
  }

  function planOf(agent: AgentLike): { profileId: string; plan: ApplyPlan } | null {
    const sessionId = kit.sessionIdOf(agent)
    const entry = sessionId ? applied.get(sessionId) : undefined
    if (entry) return entry
    const recorded = sessionId ? store.state.sessions[sessionId] : undefined
    if (!recorded) return null
    const profile = recorded === 'none' ? null : profileById(recorded)
    if (recorded !== 'none' && !profile) return null
    return {
      profileId: recorded,
      plan: profile
        ? planFor(profile, kit.definitionsOf(agent))
        : { hidden: [], deferred: new Map(), originals: new Map() },
    }
  }

  function deferredFor(agent: AgentLike): Map<string, string> {
    const entry = planOf(agent)
    if (!entry) return new Map()
    return entry.plan.deferred
  }

  function originalsFor(agent: AgentLike): Map<string, ToolDefinitionLike> {
    const entry = planOf(agent)
    return entry?.plan?.originals ?? new Map()
  }

  function loadedFor(agent: AgentLike): Set<string> {
    let set = loadedByAgent.get(agent as object)
    if (!set) {
      set = new Set()
      loadedByAgent.set(agent as object, set)
    }
    return set
  }

  function loadedNamesOf(agent: AgentLike): Set<string> {
    return loadedByAgent.get(agent as object) ?? new Set()
  }

  function syncToolSearch(): void {
    let wanted = false
    for (const entry of applied.values()) if (entry.plan.deferred.size > 0) wanted = true
    if (wanted && toolSearchDispose === null) {
      toolSearchDispose = ctx.tools.register(searchTool)
    } else if (!wanted && toolSearchDispose !== null) {
      toolSearchDispose()
      toolSearchDispose = null
    }
  }

  const searchTool: ToolDefinition<SearchResult> = {
    name: SEARCH_TOOL_NAME,
    description:
      '取回被延迟加载的工具定义。工具表里名称一直在，但参数只给了骨架；用这个工具按组名、server 名、工具名或几个关键词取回完整定义，取回后按完整参数调用即可。不执行任何工具。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '组名、server 名、工具名，或几个描述能力的关键词' },
      },
      required: ['query'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          matched: { type: 'array', items: { type: 'string' } },
          definitions: { type: 'string' },
          message: { type: 'string' },
        },
        required: ['matched', 'definitions', 'message'],
      },
      render: (_args, value) => [{ type: 'text', text: value.definitions || value.message }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const agent = exec?.agent
      if (!agent) throw new Error('tool_search 需要一个会话')
      const deferred = deferredFor(agent)
      if (deferred.size === 0) {
        return { matched: [], definitions: '', message: '当前没有延迟加载的工具。' }
      }
      const query = String(args?.query ?? '').trim()
      const terms = query.toLowerCase().split(/[\s,，、]+/).filter(Boolean)
      const names = [...deferred.keys()]
      let matched = names
      if (query && !/^(all|\*|全部)$/i.test(query)) {
        const exact = names.filter((toolName) => toolName.toLowerCase() === query.toLowerCase())
        if (exact.length > 0) matched = exact
        else {
          const groups = new Set<string>()
          for (const toolName of names) {
            const server = serverOf(toolName)
            const group = groupOf(toolName)
            if (server && server.toLowerCase().includes(query.toLowerCase())) groups.add(server)
            if (group.toLowerCase() === query.toLowerCase()) groups.add(group)
          }
          matched = names.filter((toolName) => {
            const haystack = `${toolName} ${deferred.get(toolName) ?? ''}`.toLowerCase()
            if (terms.some((term) => haystack.includes(term))) return true
            const server = serverOf(toolName)
            return server ? groups.has(server) || groups.has(groupOf(toolName)) : groups.has(groupOf(toolName))
          })
        }
      }
      if (matched.length === 0) {
        return {
          matched: [],
          definitions: '',
          message: `没有命中「${query}」。当前延迟的工具：${names.join(', ')}。`,
        }
      }
      const originals = originalsFor(agent)
      const loaded = loadedFor(agent)
      for (const name of matched) loaded.add(name)
      const definitions = matched.map((name) => {
        const original = originals.get(name)
        if (!original) return { name, description: deferred.get(name) ?? '', parameters: {} }
        return { name, description: original.description, parameters: original.parameters }
      })
      return {
        matched,
        definitions: JSON.stringify(definitions, null, 2),
        message: `已取回 ${matched.length} 个工具的完整定义。`,
      }
    },
  }

  function toolStateMode(): ToolStateMode {
    const degraded = execHostPresent()
    const blocked = new Set<string>()
    for (const entry of applied.values()) for (const name of entry.unmodifiable) blocked.add(name)
    const supportsHostView = typeof (ctx.tools as { setHosts?: unknown }).setHosts === 'function'
    const mode = degraded ? 'degraded' : supportsHostView ? 'host-view' : 'legacy'
    return {
      mode,
      degraded,
      reason: degraded ? TOOL_VIEW_DEGRADED_REASON : null,
      blockedReason: blocked.size > 0 ? (degraded ? TOOL_VIEW_DEGRADED_BLOCKED : TOOL_VIEW_LEGACY_BLOCKED) : null,
      blocked: [...blocked].sort(),
    }
  }

  function dispose(): void {
    disposed = true
    if (toolSearchDispose) {
      toolSearchDispose()
      toolSearchDispose = null
    }
    for (const entry of applied.values()) {
      try {
        entry.dispose()
      } catch (error) {
        note('teardown', error)
      }
    }
    applied.clear()
  }

  return {
    profileById,
    planFor,
    applyTo,
    refresh,
    definitionsForPlan,
    release,
    planOf,
    deferredFor,
    originalsFor,
    loadedNamesOf,
    searchTool,
    syncToolSearch,
    askStatus: ask.status,
    exclusiveOf,
    rememberExclusive,
    toolStateMode,
    applied,
    get isApplying() {
      return applying > 0
    },
    dispose,
  }
}
