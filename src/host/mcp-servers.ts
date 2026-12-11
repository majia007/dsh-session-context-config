/**
 * 宿主当前已配置/已注册的 MCP server 名。
 *
 * 为什么需要它：内置连接器（`linear` / `notion` / `tencent-docs`）按 **server 名**注册正文段
 * （`name: SERVER_NAME`，不带 `mcp:` 前缀），光看段名认不出这是服务器指令，只能拿宿主
 * 的 server 名单比对。名单来自 `mcpManager.list()`（配置项 + 插件注册项），而不是靠
 * 「工具目录里有没有该 server 的工具」——按需加载（`toolLoading: 'on-demand'`）时工具
 * 可能还没进目录，靠工具反查会漏判、让该关的段留在请求里。
 *
 * `mcpManager` 是可选服务：不在 `inject` 名单里（否则单装启动失败），用 `ctx.get` 取；
 * 宿主没有这个服务（旧版本、测试桩）时返回空集合，调用方自行退回按工具名反查。
 */
import type { HostContext } from '../types.ts'

/** `mcpManager.list()` 元素里本模块唯一用到的字段。 */
interface ManagedServerView {
  name?: unknown
}

/**
 * 读一次宿主的 MCP server 名单。
 * @param ctx - 宿主 context（用 `ctx.get` 可选取 `mcpManager`）。
 * @param note - 诊断记账；读失败不抛出，返回已收集到的部分。
 * @returns server 名集合；没有 `mcpManager` 时为空集合。
 */
export function mcpServerNames(ctx: HostContext, note: (source: string, error: unknown) => void): Set<string> {
  const names = new Set<string>()
  try {
    const manager = ctx.get('mcpManager') as { list?: () => ManagedServerView[] } | undefined
    for (const entry of manager?.list?.() ?? []) {
      const name = String(entry?.name ?? '')
      if (name) names.add(name)
    }
  } catch (error) {
    note('mcp servers', error)
  }
  return names
}
