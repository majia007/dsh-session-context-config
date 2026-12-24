# AGENTS.md — Host 半边（档位应用与消息装配）

覆盖：`src/index.ts`、`src/host/**`、`src/baseline.ts`、`src/tool-guides.ts`、`src/tool-names.ts`、`src/types.ts`。跨模块约定与构建/安装/热重载见 [`../../AGENTS.md`](../../AGENTS.md)；Client 半边见 [`../client/AGENTS.md`](../client/AGENTS.md)。

深度机制与完整坑库已按主题拆进 `docs/`，修改前先按下面路由表定位对应专题：

| 专题文档 | 何时读 |
|---|---|
| [`docs/host-tools-and-catalog.md`](../../docs/host-tools-and-catalog.md) | 改四级解析、延迟占位、`tool_search`、宿主视图/`tool-exec-host` 降级、保留名、工具来源或目录枚举时 |
| [`docs/host-profiles-and-subagents.md`](../../docs/host-profiles-and-subagents.md) | 改 `agent/created` 生效边界、`sessionContextProfiles` v1 服务、子代理继承、预设/v2→v6 迁移、fork 认亲或 HTTP 鉴权时 |
| [`docs/host-prompts-and-channels.md`](../../docs/host-prompts-and-channels.md) | 改运行时上下文、system 段撤回、配套段、`complete` 人设接管、附加规则、注入通道决策或翻译链路时 |
| [`docs/host-behaviors.md`](../../docs/host-behaviors.md) | 改八项「DSH 默认行为」开关（前置/技能去重/已读指令去重/ask 超时/截断续轮/引号修复）时 |

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/index.ts` | 插件面：`name`/`inject`/`apply` 与全部事件/路由/服务装配（含 `syncChild` 与 teardown `flushHistory()`） |
| `src/types.ts` | 宿主服务面最小结构声明 |
| `src/baseline.ts` | 附加规则单一来源注册表 `BASELINE_SECTIONS`（6 固定段 + 自定义文本） |
| `src/tool-names.ts` | **共用**：宿主保留名 `RESERVED_TOOL_NAMES` / `isReservedTool`（与 Client 共享一份） |
| `src/tool-guides.ts` | **共用**：复合 `tool:*` 别名组与无工具名配套段成员表 `COMPANION_SECTION_MEMBERS` / `expandCompanionMembers` |
| `src/tokens.ts` | **共用**：面板体量分档 token 估算器与 `isCjk` 判定 |
| `src/host/constants.ts` | 状态字面量、组表、通道表、6 个内置预设、`LEADING_CONTEXT_KINDS` |
| `src/host/state.ts` | 归一化（v2→v6）、`assignments` LRU（500 条）、`validProfileIdOf` / `effectiveAssignmentOf` / `currentProfileIdOf` |
| `src/host/state-store.ts` | 状态文件加载（含 `context-profile.json` 迁移）与防抖落盘 |
| `src/host/tools.ts` | 档位解析、配套段判定、延迟占位与 `worthDeferring`（**与 Client `resolve.ts` 同规则双份**） |
| `src/host/tool-view.ts` | 宿主执行宿主视图（`ctx.tools.setHosts`）缓存与 `bypass()` |
| `src/host/profiles.ts` | `planFor` / `applyTo` / `refresh` / `release`、`definitionsForPlan`、`tool_search` 同步与独占提示词干跑 |
| `src/host/profiles-service.ts` | 对外服务 `sessionContextProfiles` v1（含 `setRootProfile`、串行队列、代次守卫、`applyRootProfileRecord`） |
| `src/host/subagent.ts` | 自动继承纯函数 `childProfile(source)` |
| `src/host/session-history.ts` | 子代理末轮纯展示快照存储（LRU 150，400ms 防抖，`turn/end` 采集） |
| `src/host/sessions.ts` | 身份解析、`isRootAgent`、`rootSessionIdOf`、可见工具与历史文本工具集 |
| `src/host/fork-inherit.ts` | fork 认亲（`parentSession` 优先，无则按继承前缀反查） |
| `src/host/baseline-runtime.ts` | 附加规则 per-agent 注册与档位归属解析 |
| `src/host/environment.ts` / `environment-facts.ts` | 环境事实 per-agent 注册释放与 platform/shell/git 探测 |
| `src/host/file-references.ts` | `ui:deliverable-file-references` 替换正文与 win32 `windowsPathNote` 追加 |
| `src/host/mcp-servers.ts` | 读宿主 `mcpManager.list()` 识别裸 server 名段 |
| `src/host/catalog.ts` | preset 并集 + 无作用域视图 + live 完整表 + 静态兜底枚举 |
| `src/host/sources.ts` | `tools.register` 栈解析 + 目录/产物扫描/MCP 约定四级来源标注 |
| `src/host/section-sources.ts` | `systemPrompt.section` 拦截检测未登记配套段 |
| `src/host/cua-tools.ts` / `known-tools.ts` / `dynamic-tools.ts` | CUA 手写兜底与两份脚本生成静态表 |
| `src/host/routes.ts` | 5 条 HTTP 路由（state/session/preview/assemble/translate）与快照/历史读写 |
| `src/host/connection-fence.ts` | **生成文件**：connection 信任栅栏（勿手改） |
| `src/host/injected.ts` / `channel-decisions.ts` | 注入消息观察分桶、`inspectInjected` 与新 kind 自动决策 |
| `src/host/instructions.ts` | 已读工作区指令去重（`tools/result` 指纹 + pre-step 剪枝） |
| `src/host/ask-shadow.ts` | `ask_user_question` legacy/timed 基线校验与遮蔽/合并定义 |
| `src/host/max-tokens-continue.ts` | 输出截断自动续轮纯记账模块 |
| `src/host/tool-args-repair.ts` | `llm/stream` 工具参数闭合双引号错位修复 |
| `src/host/translations.ts` | 工具说明按需翻译与缓存（不设超时/上限、`finishFailure` 判读） |

## 高危硬约束速查（动相关代码前必读对应专题）

- ⚠️ **`tools.register` / `restrict` 禁碰保留名（`run_code`）**；`cua_run_code` 走 `setHosts` 视图，禁往 agent 作用域 register 同名占位或重注册 `skill`（详见 `host-tools-and-catalog.md`）。
- ⚠️ **`tools/change` 必须增量 `refresh()` 且经 `definitionsForPlan` 读完整表**：整份重注册会导致当前 step `UNKNOWN_TOOL`；`getAll()` 已受 restrict 过滤（详见 `host-tools-and-catalog.md`）。
- ⚠️ **输出 schema 必须是注册表 JSON Schema 方言**（父对象 `required: [...]` 数组）；假宿主须接 `tests/host-schema.mjs` 的 `assertHostOutputSchema`。
- ⚠️ **`system-prompt/assemble` 必须 `{ prepend: true, global: true }`**；**关段是保留条目、`text` 置空（撤回语义）**，删条目撤不回已提交段；通道过滤器须在 `agent/created` 按 agent 注册（详见 `host-prompts-and-channels.md`）。
- ⚠️ **宿主无 `ctx.agents.roots()`**：根会话按 `header.origin === 'subagent'` 判；未套档位必须显式记 `none`；迁移只改结构、不改用户档位值；可选服务一律 `ctx.get(name)`、勿解构宿主服务方法（详见 `host-profiles-and-subagents.md`）。
- ⚠️ **翻译流必须判读 `finish.reason`**：非 `stop` 一律抛错且不落盘缓存（详见 `host-prompts-and-channels.md`）。

## 改 Host 的验证流程

1. `pnpm build` → `pnpm exec tsc --noEmit` → `pnpm test`（默认层含门禁读 `lib/`；改动涉及主题再跑 `test:tools` / `test:profiles` / `test:sections` / `test:channels` / `test:behaviors` / `test:baseline`；发版前 `pnpm run test:all`）；`node --check lib/index.js` 抽查产物。
2. **`applyTo` 是异步的**（独占探测干跑），调用点必须 `await`；`apply()` 末尾重装载补挂用 `void … .catch(note)`。
3. Host 热重载：对 `include:session-context-config` 调 `plugin_manager.set_plugin` 关→开，以 `application: applied` 为准。
4. 行为验收以离线会话记录为准（见 [`docs/testing-and-diagnostics.md`](../../docs/testing-and-diagnostics.md)）。

## 本文档维护

判据、记/不记清单、维护决策表见 [`../../AGENTS.md`](../../AGENTS.md)「本文档维护规则」。深度机制与新坑按主题落进对应 `docs/host-*.md`，本文只留锚点与高危一句话索引；锚点须可 grep、唯一、稳定。
