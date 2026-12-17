/**
 * 档位解析与「延迟」占位:给定一个档位和一个工具名,算它该注入、延迟还是隐藏,
 * 以及延迟时留在 tools 数组里的那份占位定义。
 *
 * 为什么延迟不是删除:占位让 tools 数组整场不变,加载动作不打断前缀缓存。
 * 完整 schema 由 tool_search 以工具结果的形式追加进历史。
 */
import { DEFER, FORCE, GROUPS, OFF, ON, type ContextProfile } from './constants.ts'
import { isReservedTool } from '../tool-names.ts'
import { COMPANION_SECTION_MEMBERS, TOOL_GUIDE_GROUPS, TOOL_GUIDE_MEMBERS } from '../tool-guides.ts'
import { estimateTokens } from '../tokens.ts'

/** 工具定义的最小面(占位与骨架只需要这三个字段)。 */
export interface ToolDefinitionLike {
  name: string
  description?: string
  parameters?: unknown
}

export function groupOf(toolName: string): string {
  for (const group of GROUPS) if (group.test(toolName)) return group.id
  return 'other'
}

export function serverOf(toolName: string): string | null {
  if (toolName.startsWith('mcp_connector_')) return 'mcp_connector'
  const match = /^mcp__([a-zA-Z0-9_-]+)__/.exec(toolName)
  return match ? match[1] : null
}

/**
 * 四态按面板顺序编号:开启(force) → 关闭(off) → 延迟(defer) → 默认(on),数字小的压过
 * 数字大的;同号时靠上的层(组 > server > 工具)优先,但同号结果相同、不产生差异。
 * 自上而下判定:组 force → 工具 force → 组 off → server force/off → 工具 off/defer
 * → 组/server defer → 注入。
 *
 * 工具级的 force 是给「其余全部延迟、只把几个工具提回注入」这种配置用的:
 * 组只承载默认值,没有它就只能逐个把不要的工具写成 off。
 */
export function effectiveState(profile: ContextProfile, toolName: string): string {
  // 宿主保留名(PTC 程序入口)恒为「开启」:宿主拒绝注册/遮蔽它、也拒绝 restrict 点名,档位物理上
  // 关不掉,所以这里不参与四态判定。配套段的成员判定走同一个函数——不早退的话,「其他」组一关,
  // run_code 仍在请求里、讲它用法的 tools:ptc-only / tools:sdk 却被撤回(工具在、说明没了)。
  if (isReservedTool(toolName)) return ON
  const group = groupOf(toolName)
  const server = serverOf(toolName)
  const groupState = profile.groups[group] ?? ON
  const serverState = server ? profile.servers[server] ?? ON : ON
  const toolState = profile.tools[toolName] ?? ON
  if (groupState === FORCE) return ON
  if (toolState === FORCE) return ON
  if (groupState === OFF) return OFF
  if (serverState === FORCE) return ON
  if (serverState === OFF) return OFF
  if (toolState === OFF) return OFF
  if (toolState === DEFER) return DEFER
  if (groupState === DEFER || serverState === DEFER) return DEFER
  return ON
}

/**
 * server 层的终态:配套段(服务器指令)跟随它,判定顺序与工具层一致。
 *
 * 组 force → 开启;组 off → 关闭;server force/off;组或 server defer → 延迟;否则开启。
 * 组 off 压过 server force,与 `effectiveState` 的层级顺序相同(工具级 force 只压组,不参与 server 层判定)。
 */
export function effectiveServerState(profile: ContextProfile, server: string, group = 'mcp'): string {
  const groupState = profile.groups[group] ?? ON
  const serverState = profile.servers[server] ?? ON
  if (groupState === FORCE) return ON
  if (groupState === OFF) return OFF
  if (serverState === FORCE) return ON
  if (serverState === OFF) return OFF
  if (groupState === DEFER || serverState === DEFER) return DEFER
  return ON
}

/** `mcp:<server>` / `mcp:<server>:tools` 段归属的 server 名;不是 MCP 服务器段时返回 null。 */
export function mcpSectionServer(sectionName: string): string | null {
  if (!sectionName.startsWith('mcp:')) return null
  const rest = sectionName.slice(4)
  if (!rest) return null
  return rest.endsWith(':tools') ? rest.slice(0, -':tools'.length) : rest
}

/**
 * 配套段是否应随其来源(工具 / MCP server / 工具族)自动隐藏。
 *
 * - `tool:*` 引导段:见 `hiddenToolGuide`;
 * - `mcp:<server>` / `mcp:<server>:tools` 服务器指令:跟随该 server 在档位里的终态,
 *   server 隐藏则不注入;server 延迟仍注入——延迟只改工具的加载方式,指令是使用说明,
 *   与 `tool:*` 的 defer 处理一致;
 * - **裸 server 名段**(`linear` / `notion` / `tencent-docs` 这类内置连接器):宿主按
 *   server 名注册段、不带 `mcp:` 前缀,只能拿宿主的 server 名单比对(见 `serverNames`;
 *   名单里没有这个段名 = 认不出 server,不裁);
 * - `COMPANION_SECTION_MEMBERS` 里的段(如 `team:policy`):段名不带工具名,按成员工具
 *   的终态判定,成员全隐藏才隐藏(理由见 `tool-guides.ts` 的表注释)。
 *
 * `context` 只在前缀成员需要真实工具名、裸 server 名需要宿主 server 名单时才由调用方
 * 传入;拿不到时按「不裁」处理——宁可多注入一段,也不要在信息不全时误删。
 *
 * 这些段都不进 `profile.sections`,面板列成只读行、不单独配置。
 */
export function hiddenCompanionSection(
  profile: ContextProfile | null | undefined,
  sectionName: string,
  context?: CompanionContext,
): boolean {
  if (!profile) return false
  const server = mcpSectionServer(sectionName)
  if (server !== null) return effectiveServerState(profile, server) === OFF
  // 裸 server 名:段名本身就是一个 MCP server 名(内置连接器这么注册)。
  if (context?.serverNames?.has(sectionName) === true) return effectiveServerState(profile, sectionName) === OFF
  const members = COMPANION_SECTION_MEMBERS[sectionName]
  if (members) return hiddenByMembers(profile, members, context?.toolNames, context?.blocked)
  return hiddenToolGuide(profile, sectionName, context?.blocked)
}

/** 判定配套段时可能需要的真实工具面(前缀成员与裸 server 名都要)。 */
export interface CompanionContext {
  /** 当前 agent **可见**的工具名;前缀成员(`stagehand_*`)按它展开。`undefined` = 宿主查询面不可用(此时保守不裁)。 */
  toolNames?: Iterable<string>
  /** 宿主已配置/已注册的 MCP server 名(拿不到宿主名单时退回由工具名反查);裸 server 名段按它识别。 */
  serverNames?: ReadonlySet<string>
  /** 降级路径下实际拦不住、仍保持注入的工具名:判定配套段时按开启处理,与面板只读行同口径。 */
  blocked?: ReadonlySet<string>
}

/**
 * 成员表判定:普通成员按名字、`前缀*` 按可见工具名展开;成员全 `off` 才隐藏。
 *
 * 前缀成员靠宿主的**可见**工具名单(被隐藏的工具不进 `schemas()`):名单里一个都没匹配上,
 * 就是这族工具对当前 agent 整族不可见,按隐藏处理——这类段的正文多为静态常量(stagehand
 * 引导就是),工具全隐藏后不会自己变空。只有名单拿不到(`toolNames` 为 undefined,宿主查询面
 * 不可用)才保守不裁。
 */
function hiddenByMembers(
  profile: ContextProfile,
  members: readonly string[],
  toolNames: Iterable<string> | undefined,
  blocked?: ReadonlySet<string>,
): boolean {
  const names = toolNames === undefined ? undefined : [...toolNames]
  return members.every((member) => {
    if (!member.endsWith('*')) return blocked?.has(member) === true ? false : effectiveState(profile, member) === OFF
    if (names === undefined) return false
    const prefix = member.slice(0, -1)
    const matched = names.filter((name) => name.startsWith(prefix))
    return matched.every((name) => blocked?.has(name) !== true && effectiveState(profile, name) === OFF)
  })
}

/**
 * 工具引导段是否应随工具一起隐藏。
 *
 * 宿主不少 tool:* 段是无条件静态文本(pwsh/jobs/goal/workflow),工具被隐藏后
 * 仍会返回正文;这里按「段所属组隐藏」或「单个工具隐藏」两种终态自动裁掉,
 * 不依赖段文本自己是否为空。`jobs`/`goal`/`schedule` 等复合段走别名组。
 */
export function hiddenToolGuide(profile: ContextProfile | null | undefined, sectionName: string, blocked?: ReadonlySet<string>): boolean {
  if (!profile || !sectionName.startsWith('tool:')) return false
  const toolName = sectionName.slice(5)
  const alias = TOOL_GUIDE_GROUPS[toolName]
  // 复合段(jobs/goal/schedule/session-query)的段名不是工具名:看成员工具的终态。
  // 有成员表时不再用所在组的 OFF 短路——工具级 force 能把成员提回注入,组 OFF
  // 已经体现在 effectiveState 里;先用组短路会让「组关闭 + 单个成员开启」
  // 出现「工具有了、引导段没了」的不一致。
  if (alias) {
    const members = TOOL_GUIDE_MEMBERS[toolName]
    if (members) return members.every((name) => blocked?.has(name) !== true && effectiveState(profile, name) === OFF)
    return (profile.groups?.[alias] ?? ON) === OFF
  }
  // 同理:普通段也统一交给 effectiveState 判定(组 OFF 在其中返回 OFF),不要再先看组。
  return blocked?.has(toolName) !== true && effectiveState(profile, toolName) === OFF
}

/**
 * 参数骨架:去掉说明/示例/默认值/标题,但**保留每个参数的名称与类型**。
 *
 * 早先只留 required 参数,省 token 更多,但会让模型/执行层看不到可选参数的类型:
 * 布尔/数字被当成字符串传(实测 `plugin_manager` 的 `enabled: false` 报
 * "must be a boolean")。参数类型是调用契约的一部分,不能省;能省的是描述文本。
 */
export function skeleton(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(skeleton)
  if (!schema || typeof schema !== 'object') return schema
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === 'additionalProperties' || key === 'title' || key === 'examples' || key === 'default' || key === 'description') continue
    if (key === 'properties' && value && typeof value === 'object') {
      out.properties = {}
      for (const [name, child] of Object.entries(value as Record<string, unknown>)) {
        ;(out.properties as Record<string, unknown>)[name] = skeleton(child)
      }
      continue
    }
    out[key] = skeleton(value)
  }
  if (out.properties && Object.keys(out.properties).length === 0) delete out.properties
  if (Array.isArray(out.enum) && (out.enum as unknown[]).length > 8) delete out.enum
  return out
}

/**
 * 延迟占位摘要的预算(估算 token)。预算是上限不是目标:首句短就整句用,不会为了凑预算变长。
 * 取 50 是按实测工具描述定的:首句中位约 20 token、九成在 36 token 以内,50 能让它们全部整句保留。
 */
export const SUMMARY_TOKEN_BUDGET = 50

/**
 * 描述首句:延迟占位的默认摘要。
 *
 * 首句在预算内整句保留;超预算才截,并在预算内从「子句边界 → 词边界」回退,都不命中才硬截——
 * 从词中间切断会把「glob pattern」截成「glob patt…」,模型反而认不出工具是干什么的。
 * 预算按估算 token 而不是字符计:同样 60 个字符,汉字约 40 token、英文只有约 17 token,
 * 按字符截等于给英文首句不到一半的额度。省略号计入预算,结果不会超出。
 */
export function firstSentence(text: unknown): string {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return ''
  const sentence = clean.split(/(?<=[。．！？.!?])\s*/)[0] ?? clean
  if (estimateTokens(sentence) <= SUMMARY_TOKEN_BUDGET) return sentence
  // 按码点取前缀(不切断代理对),二分找「带省略号仍不超预算」的最长前缀。
  const chars = [...sentence]
  let length = 0
  for (let low = 0, high = chars.length; low <= high;) {
    const middle = (low + high) >> 1
    if (estimateTokens(`${chars.slice(0, middle).join('')}…`) <= SUMMARY_TOKEN_BUDGET) {
      length = middle
      low = middle + 1
    } else {
      high = middle - 1
    }
  }
  const prefix = chars.slice(0, length).join('')
  const boundary = [...prefix.matchAll(/[，；、,;]|\s/g)].pop()
  const head = (boundary === undefined ? prefix : prefix.slice(0, boundary.index)).replace(/[，；、,;\s]+$/, '')
  return `${head || prefix}…`
}

/** 摘要优先级:server 手写 > 组手写 > 原描述首句 > 工具名。 */
export function summaryFor(profile: ContextProfile, toolName: string, description: string | undefined): string {
  const group = groupOf(toolName)
  const server = serverOf(toolName)
  return (
    profile.summaries[server ?? ''] ??
    profile.summaries[group] ??
    firstSentence(description) ??
    toolName
  ) || toolName
}

/** 延迟占位描述的固定前缀:既是模型看到的标记,也是来源解析识别「这不是原注册」的依据。 */
export const DEFERRED_DESCRIPTION_PREFIX = '【延迟】'

/** 占位描述的固定后缀:告诉模型怎么把完整定义取回来。 */
export const DEFERRED_DESCRIPTION_SUFFIX = '（完整参数用 tool_search）'

/**
 * 占位标记(前缀 + 取回提示)本身的估算 token 成本。
 *
 * 延迟只在**省下的 token 超过它**时才划算:小工具的完整定义本来就短,套上标记反而更长。
 * 判据见 `worthDeferring`。
 */
export const DEFERRED_MARKER_TOKENS = estimateTokens(`${DEFERRED_DESCRIPTION_PREFIX}${DEFERRED_DESCRIPTION_SUFFIX}`)

export function placehold(schema: ToolDefinitionLike, summary: string): { name: string; description: string; parameters: unknown } {
  return {
    name: schema.name,
    description: `${DEFERRED_DESCRIPTION_PREFIX}${summary}${DEFERRED_DESCRIPTION_SUFFIX}`,
    parameters: skeleton(schema.parameters ?? { type: 'object', properties: {} }),
  }
}

/**
 * 把一份工具定义复制成占位形态,保留原对象的原型、属性描述符与全部回调(execute/output/host/resolveHost 等)。
 *
 * 不能用普通对象展开:宿主里经执行主机或其它包装层派生的定义可能带 getter 或原型方法,
 * 展开会把它们变成普通值甚至丢掉;而对象身份由调用方按原定义缓存,这里只负责复制。
 */
export function withPlaceholder<T extends ToolDefinitionLike>(definition: T, summary: string): T {
  const shape: { name: string; description: string; parameters: unknown } = placehold(definition, summary)
  const source = definition as unknown as Record<string, unknown>
  if (typeof source !== 'object' || source === null) return { ...(source as object), ...shape } as unknown as T
  const descriptors = Object.getOwnPropertyDescriptors(source as object) as Record<PropertyKey, PropertyDescriptor>
  const values: Record<'name' | 'description' | 'parameters', unknown> = {
    name: shape.name,
    description: shape.description,
    parameters: shape.parameters,
  }
  for (const key of ['name', 'description', 'parameters'] as const) {
    descriptors[key] = { value: values[key], enumerable: true, configurable: true, writable: true }
  }
  return Object.create(Object.getPrototypeOf(source as object) as object | null, descriptors) as T
}

/** 这份定义是不是本插件自己注册的延迟占位(不能再拿它当完整定义算一次成本)。 */
export function isDeferredPlaceholder(definition: ToolDefinitionLike): boolean {
  return String(definition.description ?? '').startsWith(DEFERRED_DESCRIPTION_PREFIX)
}

/** 一份工具定义(名字 + 描述 + 参数 JSON)的估算体量:目录面板与延迟决策共用同一份口径。 */
export function definitionTokens(definition: ToolDefinitionLike): number {
  const parameters = definition.parameters ? JSON.stringify(definition.parameters) : ''
  return estimateTokens(`${definition.name}${definition.description ?? ''}${parameters}`)
}

/** 延迟占位(名字 + 占位描述 + 骨架参数)的估算体量。 */
export function placeholderTokens(definition: ToolDefinitionLike, summary: string): number {
  const placeholder = placehold(definition, summary)
  return estimateTokens(`${placeholder.name}${placeholder.description}${JSON.stringify(placeholder.parameters)}`)
}

/** 延迟能省下的估算 token;负数表示占位比完整定义更长。 */
export function deferSaving(definition: ToolDefinitionLike, summary: string): number {
  return definitionTokens(definition) - placeholderTokens(definition, summary)
}

/**
 * 这个工具值不值得延迟:占位必须比完整定义省出**超过标记成本**的 token。
 *
 * 实测(会话语料里 128 份真实定义):`job_list` 35 → 41、`schedule_view` 39 → 43、
 * `team_task_get` 59 → 61,延迟是净亏;`web_fetch` / `revoke_plan_grants` 这类只省 1~2 token,
 * 也抵不掉标记成本。这类工具照配置记成「延迟」,但落地时直接注入完整定义——
 * 占位存在的意义是省上下文,省不动就不该多花。
 */
export function worthDeferring(definition: ToolDefinitionLike, summary: string): boolean {
  return deferSaving(definition, summary) > DEFERRED_MARKER_TOKENS
}
