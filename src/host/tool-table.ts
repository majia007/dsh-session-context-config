/**
 * 宿主工具表读取的统一入口。
 *
 * 0.3.0 用 `ctx.tools.getAll(scope)`（工具执行器改根注册表后 `schemas()` 被移除），
 * rc.5 及更早分别有 `schemas(scope)`（投影后的 schema）与 `definitions(scope)`（完整定义）。
 * 两代都按存在性探测，因此同一份代码同时适配；偏好的读取面按调用方语义选择：
 * 面板目录要 schema，档位改写要完整定义。
 *
 * 都取不到时抛错，由调用方按「查询面不可用」降级（空数组 / undefined 的语义分开保留）。
 */

/** 工具表条目里本仓库用到的字段。 */
export interface ToolTableEntry {
  readonly name?: unknown
  readonly description?: unknown
  readonly parameters?: unknown
}

interface ToolTableFace {
  getAll?(scope?: unknown): unknown
  schemas?(scope?: unknown): unknown
  definitions?(scope?: unknown): unknown
}

function readFrom(tools: unknown, scope: unknown, names: ReadonlyArray<'getAll' | 'schemas' | 'definitions'>): ToolTableEntry[] {
  const table = tools as ToolTableFace | undefined
  for (const name of names) {
    const read = table?.[name]
    if (typeof read !== 'function') continue
    const result = read.call(table, scope)
    if (Array.isArray(result)) return result as ToolTableEntry[]
  }
  throw new Error(`宿主没有可用的工具表读取入口(${names.join('/')})`)
}

/**
 * 读一个作用域的投影 schema（面板目录、可见工具名）。
 * @param tools - `ctx.tools`（按最小面收窄，避免把宿主签名写死）。
 * @param scope - agent 或 ScopeKey；省略表示无作用域视图。
 * @returns 工具表条目数组。
 */
export function readToolSchemas(tools: unknown, scope?: unknown): ToolTableEntry[] {
  return readFrom(tools, scope, ['getAll', 'schemas', 'definitions'])
}

/**
 * 读一个作用域的完整工具定义（档位改写、占位注册要 execute/render）。
 * @param tools - `ctx.tools`。
 * @param scope - agent 或 ScopeKey。
 * @returns 工具定义条目数组。
 */
export function readToolDefinitions(tools: unknown, scope?: unknown): ToolTableEntry[] {
  return readFrom(tools, scope, ['getAll', 'definitions', 'schemas'])
}
