/**
 * CUA 工具静态定义（手写补充表）。
 *
 * 为什么需要：`cua` / `cua_run_code` 由 web-app bundle 的 CUA provider 在
 * `agent/created` 时按 Agent 作用域注册，不在 preset 自身的作用域里，也没有
 * 进 `docs/tool-catalog.md`；目录枚举、live Agent 补读与全局视图都拿不到时
 * （例如没有任何 live 会话，或当前没有 ptc 预设的 live Agent）需要一条静态兜底，
 * 否则面板只看到 `cua_run_code` 或两者都不列。
 *
 * 来源：deepseek-harness 0.3.0-rc.4
 * - `cua` 描述：packages/computer-use/cua/src/index.ts（`tool.name = 'cua'`）
 * - `cua_run_code` 描述：packages/computer-use/cua/src/tool-registration.ts（programDescription）
 * - 模式归属：packages/bundle/web-app/cua.patch.yml（agentPreset: ptc）与
 *   tool-registration.ts 的 modeOf（ptc → raw `cua`，其余 → program `cua_run_code`）
 *
 * 参数 schema 只用于面板展示与体量估算，不参与运行期校验；运行期仍以 Agent 上的
 * 真定义为准，三路枚举任一拿到真定义时静态条目不会顶替它。
 */
import type { DynamicToolDefinition } from './dynamic-tools.ts'

export interface CuaToolDefinition extends DynamicToolDefinition {
  /** 这些预设不提供该工具（与 `presets` 叠加过滤）。 */
  excludePresets?: readonly string[]
}

export const CUA_TOOL_DEFINITIONS: readonly CuaToolDefinition[] = [
  {
    name: 'cua',
    pkg: '@deepseek-ai/dsh-cua',
    description: 'Inspect desktop access, select an application and window, read accessibility state, capture screenshots or dispatch input. Use appHandle from getApp; verify actions by reading fresh state.',
    parameters: {
      type: 'object',
      additionalProperties: true,
      properties: {
        method: { type: 'string', description: 'Desktop operation method to call.' },
        params: { type: 'object', description: 'Method-specific operation parameters.' },
      },
      required: ['method', 'params'],
    },
    // 只有 composed preset === 'ptc' 的 Agent 注册原始 cua。
    presets: ['ptc'],
  },
  {
    name: 'cua_run_code',
    pkg: '@deepseek-ai/dsh-cua',
    description: "Run a TypeScript program to observe and operate desktop applications. The global cua object is ready to use; retain application and window objects across calls. Call other session tools directly outside cua_run_code. Use inspect(...values) to display selected text and images. Each program starts in the Session's current directory. Running programs keep their initial directory.",
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        code: { type: 'string', description: "The TypeScript program to execute, following this tool's execution instructions." },
        description: { type: 'string', description: 'Clear, concise description of what this program does in active voice, 5-10 words (shown in the UI).' },
      },
      required: ['code', 'description'],
    },
    presets: null,
    excludePresets: ['ptc'],
  },
]
