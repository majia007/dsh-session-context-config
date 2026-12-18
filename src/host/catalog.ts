import { GROUPS, SEARCH_TOOL_NAME } from './constants.ts'
import { definitionTokens, firstSentence, groupOf, isDeferredPlaceholder, placeholderTokens, serverOf, worthDeferring } from './tools.ts'
import { isReservedTool } from '../tool-names.ts'
import { CUA_TOOL_DEFINITIONS } from './cua-tools.ts'
import { DYNAMIC_TOOL_DEFINITIONS } from './dynamic-tools.ts'
import { readToolSchemas } from './tool-table.ts'
import type { SourceIndex, ToolSource } from './sources.ts'
import type { AgentLike, HostContext } from '../types.ts'

export interface CatalogTool {
  name: string
  description: string
  group: string
  server: string | null
  chars: number
  tokens: number
  /** 延迟时的初始占用：占位定义（【延迟】摘要 + 参数类型骨架）的估算 token。 */
  deferTokens: number
  /** 延迟是否比完整定义省（省下的必须超过【延迟】标记成本）；false 时运行时按完整定义注入。 */
  deferWorthwhile: boolean
  modes: string[]
  /** 宿主保留名（PTC 程序入口）：档位不能隐藏/延迟/遮蔽它，面板渲染成只读行 + 原因。 */
  readonly: boolean
  /** 只读原因(保留名由面板用固定文案;降级拦截时由快照按 Host 的降级说明补上)。 */
  readonlyReason?: string
  /** 工具来源(谁注册的);解析不出时缺省,面板显示「未识别」。 */
  source?: ToolSource
}

export interface Catalog {
  presets: Array<{ id: string; name: string; tools: CatalogTool[] }>
  defaultPreset: string
  tools: CatalogTool[]
  groups: Array<{ id: string; title: string }>
}

/** 目录构建:枚举 agent preset 组合的工具表,15 秒缓存。 */
export function createCatalog(
  ctx: HostContext,
  note: (source: string, error: unknown) => void,
  sources: SourceIndex,
  definitionsForPlan?: (agent: AgentLike) => readonly { name?: unknown; description?: unknown; parameters?: unknown }[],
) {
  let catalogCache: { at: number; value: Catalog } | null = null

  function toolEntry(schema: { name?: unknown; description?: unknown; parameters?: unknown }): CatalogTool {
    const name = String(schema.name ?? '')
    const description = String(schema.description ?? '')
    const parameters = schema.parameters ? JSON.stringify(schema.parameters) : ''
    const chars = name.length + description.length + parameters.length
    // 延迟占位走运行时同一条构造（占位描述 + 参数骨架），估算才和真机注入对得上。
    // 摘要按默认规则（描述首句）取：目录跨档位共享，profile.summaries 的自定义摘要不逐档位重算。
    const definition = { name, description, parameters: schema.parameters }
    const summary = firstSentence(description) || name
    return {
      name,
      // 全文下发：面板要能读完整说明（列宽不够由 CSS 折行），不再截前 N 字符。
      description,
      group: groupOf(name),
      server: serverOf(name),
      chars,
      // 与面板其它体量文案同一个估算器(汉字与拉丁分档)、同一份构造,不在工具这里另立一套。
      tokens: definitionTokens(definition),
      deferTokens: placeholderTokens(definition, summary),
      // 运行时判定不值得延迟的工具按完整定义注入,面板不画「省到多少」的箭头。
      deferWorthwhile: worthDeferring(definition, summary),
      // 宿主保留名(PTC 程序入口):档位面对它没有作用面,面板只读展示。
      readonly: isReservedTool(name),
      modes: [],
    }
  }

  async function buildCatalog(): Promise<Catalog> {
    const now = Date.now()
    if (catalogCache && now - catalogCache.at < 15000) return catalogCache.value
    const presets: Catalog['presets'] = []
    let defaultPreset = 'standard'
    const registry = ctx.get('agentPresets') as {
      list?: () => Promise<Array<{ id: string; name?: string }>>
      acquireScope?: (id: string) => Promise<{
        key: unknown
        dispose?: () => Promise<void>
        [Symbol.asyncDispose]?: () => Promise<void>
      }>
    } | undefined
    try {
      const registryConfig = ctx.get('agentPresetRegistry') as { config?: { default?: string } } | undefined
      if (registryConfig?.config?.default) defaultPreset = registryConfig.config.default
    } catch {
      /* 老宿主没有这个服务 */
    }
    try {
      const list = registry?.list ? await registry.list() : []
      for (const preset of list) {
        let tools: CatalogTool[] = []
        try {
          if (!registry?.acquireScope) throw new Error('agentPresets.acquireScope 不可用')
          // 必须作为方法调用：宿主实现内部要用 this.retain，解构成局部函数后 receiver 丢失。
          const lease = await registry.acquireScope(preset.id)
          try {
            tools = (readToolSchemas(ctx.tools, lease.key) as Array<{ name?: unknown; description?: unknown; parameters?: unknown }>)
              .filter((schema) => schema.name !== SEARCH_TOOL_NAME)
              .map(toolEntry)
          } finally {
            // 当前宿主用 Symbol.asyncDispose 释放租约；旧宿主可能给 dispose()，两个都兜住。
            const asyncDispose = lease[Symbol.asyncDispose]
            if (typeof asyncDispose === 'function') await asyncDispose.call(lease)
            else await lease.dispose?.()
          }
        } catch (error) {
          note(`catalog:${preset.id}`, error)
        }
        tools.sort((a, b) => a.name.localeCompare(b.name))
        presets.push({ id: preset.id, name: preset.name || preset.id, tools })
      }
    } catch (error) {
      note('catalog', error)
    }
    const union = new Map<string, CatalogTool>()
    for (const preset of presets) {
      for (const tool of preset.tools) {
        if (!union.has(tool.name)) union.set(tool.name, { ...tool, modes: [] })
        union.get(tool.name)!.modes.push(preset.id)
      }
    }
    // 补充目录:按 Agent 放行的工具(上游 AgentToolRegistry,如 team_task_* / web_fetch /
    // exit_plan_mode)只对被 set() 过的 Agent 可见,preset 作用域的枚举恒为空集——上面
    // 按 preset 读目录根本列不出来(实测 team_task_* 在面板里整行缺失)。三路补读:
    // ① 无作用域视图列出全部已注册工具(全局行注册的放行注册表,如 tool-agent-team),
    //    这些工具在每个 preset 的作用域链里都可达,modes 记为全部 preset;
    // ② live Agent 的视图(preset 拥有的放行注册表,如 tool-web / plan-mode 的工具
    //    只在该 Agent 被放行时出现),记到该 Agent 所属 preset 名下。
    // 本插件给延迟工具注册在 Agent 作用域的占位不是原定义,②跳过占位条目(原定义已在
    // preset 并集里或由 ①补上),免得面板拿占位描述算体量。
    const addSupplement = (schema: { name?: unknown; description?: unknown; parameters?: unknown }, presetIds: string[]): void => {
      const name = String(schema.name ?? '')
      if (!name || name === SEARCH_TOOL_NAME || union.has(name)) return
      const entry = toolEntry(schema)
      entry.modes = [...presetIds]
      union.set(name, entry)
      for (const preset of presets) {
        if (!presetIds.includes(preset.id)) continue
        preset.tools.push({ ...entry })
      }
    }
    try {
      const raw = readToolSchemas(ctx.tools) as Array<{ name?: unknown; description?: unknown; parameters?: unknown }>
      for (const schema of raw) addSupplement(schema, presets.map((preset) => preset.id))
    } catch (error) {
      note('catalog:unscoped', error)
    }
    const liveAgents = typeof ctx.agents?.list === 'function' ? ctx.agents.list() : []
    for (const agent of liveAgents) {
      try {
        // 用完整表而不是模型视图:延迟占位会把 cua_run_code 这类只经 agent 作用域 include 提供的
        // 工具描述换成【延迟】形态,而它又不在 preset 并集里;按视图读会把它从目录里整行漏掉。
        const raw = (definitionsForPlan
          ? definitionsForPlan(agent)
          : readToolSchemas(ctx.tools, agent)) as Array<{ name?: unknown; description?: unknown; parameters?: unknown }>
        let ownerPreset: string | null = null
        try {
          ownerPreset = (registry as { presetForSession?: (session: unknown) => string | null } | undefined)?.presetForSession?.(agent.session ?? null) ?? null
        } catch {
          ownerPreset = null
        }
        const presetIds = ownerPreset && presets.some((preset) => preset.id === ownerPreset) ? [ownerPreset] : []
        for (const schema of raw) {
          if (isDeferredPlaceholder({ name: String(schema.name ?? ''), description: typeof schema.description === 'string' ? schema.description : undefined, parameters: schema.parameters })) continue
          addSupplement(schema, presetIds)
        }
      } catch (error) {
        note('catalog:agent', error)
      }
    }
    // ③ 静态兜底:没有任何 live Agent 被放行时上面两路仍缺行(如没人进过计划模式时
    // exit_plan_mode、没人加载 Office skill 时 document_*、没有 ptc/程序模式 live Agent
    // 时 CUA 的 cua / cua_run_code)。用随包发布的静态定义补读,只对真装载了的包生效。
    // 名单拿不到(老桩没有该方法,或注册表读不到)时按「不设门」:
    // 宁可多列一行(来源 tooltip 会写「当前组合没有装载该包」),也不静默丢掉补读。
    const loadedPkgs = typeof sources.loadedPackages === 'function' ? sources.loadedPackages() : null
    const staticDefinitions: ReadonlyArray<{
      name: string
      pkg: string
      description: string
      parameters: unknown
      presets: readonly string[] | null
      excludePresets?: readonly string[]
    }> = [...DYNAMIC_TOOL_DEFINITIONS, ...CUA_TOOL_DEFINITIONS]
    for (const def of staticDefinitions) {
      if (union.has(def.name)) continue
      if (loadedPkgs !== null && !loadedPkgs.has(def.pkg)) continue
      const presetIds = (def.presets ?? presets.map((preset) => preset.id))
        .filter((id) => presets.some((preset) => preset.id === id) && !(def.excludePresets ?? []).includes(id))
      if (presetIds.length === 0) continue
      addSupplement({ name: def.name, description: def.description, parameters: def.parameters }, presetIds)
    }
    for (const preset of presets) preset.tools.sort((a, b) => a.name.localeCompare(b.name))
    // 来源按工具名统一解析一次:preset 之间同名工具是同一份注册,归属也相同。
    // 描述一并带上:同名多实现(pwsh)与动态命名的工具要靠它消歧。
    const targets = [...union.values()].map((tool) => ({ name: tool.name, description: tool.description }))
    try {
      await sources.resolveMany(targets)
    } catch (error) {
      note('sources', error)
    }
    for (const tool of union.values()) tool.source = sources.resolve(tool.name)
    for (const preset of presets) {
      for (const tool of preset.tools) tool.source = sources.resolve(tool.name)
    }
    if (!presets.some((preset) => preset.id === defaultPreset)) defaultPreset = presets[0]?.id ?? ''
    const value: Catalog = {
      presets,
      defaultPreset,
      tools: [...union.values()].sort((a, b) => a.name.localeCompare(b.name)),
      groups: GROUPS.map(({ id, title }) => ({ id, title })),
    }
    catalogCache = { at: now, value }
    return value
  }

  /** 状态变更后让下一次快照重建目录(工具表可能变)。 */
  function invalidate(): void {
    catalogCache = null
  }

  return { buildCatalog, invalidate }
}
