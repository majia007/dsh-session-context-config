# 测试分层详情与会话记录诊断

本文档承接 [`AGENTS.md`](../AGENTS.md) 拆出的 29 份测试脚本主题映射与会话记录离线诊断细节。

## 测试主题脚本与文件映射

默认 `pnpm test` 跑**门禁层 + 核心快测**（`scripts/harness.mjs` + `tests/shared-vendored.test.mjs` 读 `lib/`，跑前先 `pnpm build`；核心快测 `host.test.mjs`、`channel-decisions.test.mjs`、`tokens.test.mjs`、`max-tokens-continue.test.mjs`、`sessions.test.mjs` 直读 `src`）。

主题脚本直读 `src/`（Node 类型剥离），不跑 harness、不读 `lib/`，无需先 build。全部脚本的文件并集须恒等于 `tests/**/*.test.mjs`（增删测试文件时同步改对应脚本）：

| 脚本 | 覆盖主题 | 测试文件 |
|---|---|---|
| `test:tools` | 工具三态判定、延迟占位、执行视图与目录来源 | `host.test.mjs`、`reserved-tools.test.mjs`、`tool-view.test.mjs`、`catalog.test.mjs`、`sources.test.mjs` |
| `test:profiles` | 内置预设、状态迁移、会话套档决策、显式指派服务与子代理继承历史 | `defaults.test.mjs`、`session-decision.test.mjs`、`sessions.test.mjs`、`profiles-service.test.mjs`、`profiles-apply.test.mjs`、`subagent-inherit.test.mjs` |
| `test:sections` | 系统段迁移、人设独占判据与快照装配面 | `sections.test.mjs`、`routes.test.mjs` |
| `test:channels` | 新 kind 默认拦截决策、已读指令去重与注入清单 | `channel-decisions.test.mjs`、`instructions.test.mjs`、`injected.test.mjs`、`routes.test.mjs` |
| `test:behaviors` | 「DSH 默认行为」改写：ask 接管、截断续轮与工具参数引号错位修复 | `ask-shadow.test.mjs`、`max-tokens-continue.test.mjs`、`tool-args-repair.test.mjs` |
| `test:baseline` | 附加规则契约结构与运行时、环境事实 | `baseline.test.mjs`、`baseline-runtime.test.mjs` |
| `test:client` | 面板纯逻辑与翻译显示（含 Host 侧译文运行时） | `diagnostics.test.mjs`、`draft.test.mjs`、`prefs.test.mjs`、`sticky.test.mjs`、`tokens.test.mjs`、`tool-translations.test.mjs`、`translations.test.mjs` |

- 跨主题重复列出：`routes.test.mjs`（快照干跑同时含段/上下文与通道数据）在 `test:sections` 与 `test:channels` 各一份。
- 门禁文件 `shared-vendored.test.mjs` 不归任何主题脚本，只走默认层与 `test:all`。
- `scripts/smoke.mjs` 的依赖（react / react-dom / happy-dom）来自 devDependencies：**happy-dom 的 `window`/`document` 必须在 `require('react-dom')` 之前装成全局**，否则 React 按 `canUseDOM` 走 IE9 polyfill，受控输入框的 `input` 事件不会触发 `onChange`（断言看着绿，实际没驱动组件）。

## 排查会话记录（通道/档位是否生效）

解码 `$DSH_HOME/sessions/**/session.v4.jsonl.zstd`（**多帧 zstd**，每次追加新起一帧；Node 的 `zstdDecompressSync` / `createZstdDecompress` 只解第一帧，按 magic `28 b5 2f fd` 切帧后逐帧解压才是完整 JSONL），检查：

- `session` 头与该会话在 `session-context-config.json` 里的档位（prompt override、sections off、channels off、contexts off、baseline）。
- 每个 step 的 `system` 文本长度与预览：`system (empty)` = 人设段为空、附加规则全关、其它 system 段全关/全空。
- `user` 消息的 `source.kind`：`time-context` 出现 = 时间采样未过滤；`agent-instructions` 出现 = 工作区指令未过滤（可区分「配置没生效」与「过滤器顺序不对」）。
- `request/header` 的 `tools` 数量：`tools=0` = 工具全被隐藏，说明档位确实应用到了该会话。
