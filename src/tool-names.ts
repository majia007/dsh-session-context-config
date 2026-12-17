/**
 * 宿主保留的工具名（Host 与 Client 共用这一份）。
 *
 * `run_code` 是 PTC 的程序入口（宿主 `packages/core/tools/src/contracts.ts` 的 `RUN_CODE_NAME`）；
 * 要限制 PTC 的能力，正确做法是控制程序能调用的那些工具，而不是关掉入口本身。宿主对它有三条硬拒绝：
 * 注册同名（`entries.ts` 的「cannot be registered or shadowed」）、
 * `restrict()` 的 allow/deny 点名（`index.ts` 的「cannot name reserved PTC program entry」）。
 * 档位里把它记成「关闭」时若不跳过，`restrict({deny:['run_code']})` 会抛错，整次档位应用就此中断
 * （其余工具、上下文、人设全都不落地）——所以它进只读项：planFor 跳过、面板禁用、restrict 兜底。
 *
 * 为什么这个文件是共用的：Host 的档位解析（`host/tools.ts` 的 `effectiveState`）与 Client 的显示
 * 解析（`client/state/resolve.ts` 的 `effective`）必须用同一张表——两处各写一份时没有任何测试能兜住
 * 漂移，症状是「面板说开启、Host 按关闭裁掉配套段」。这里只放数据与纯判定、不依赖运行时与宿主服务，
 * 所以 Host 半边与 client bundle 都能直接 import（与 `tool-guides.ts` / `tokens.ts` 同一层用法）。
 *
 * 这张表只放「宿主声明了保留」的名字；**不要**按「PTC 相关」自行扩大：`cua_run_code` 是普通的
 * PTC 程序工具（computer-use 注册），没有保留名约束——正常路径由宿主视图拦截；只有
 * `tool-exec-host` 在位降级时它才因拦不住而显示为只读（原因走 `toolState`/`readonlyReason`，
 * 不进这张保留名表）。DSH 升级后按 checkout 的 `RUN_CODE_NAME` 与那两处 throw 复核。
 */
export const RESERVED_TOOL_NAMES: ReadonlySet<string> = new Set(['run_code'])

/** 该名字是不是宿主保留名：档位不能隐藏、延迟、遮蔽它，终态恒为开启。 */
export function isReservedTool(toolName: string): boolean {
  return RESERVED_TOOL_NAMES.has(toolName)
}
