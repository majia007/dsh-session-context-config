# AGENTS.md — @jia-tools/dsh-session-context-config（上下文档位）

## 项目概述

DSH 持久插件（bundle）：为新会话与显式指派的子代理选择注入的工具、系统提示词、运行时上下文与默认行为改写。Host 负责档位解析与装配，Client 提供配置面板与两个切换 chip。

- **权限与作用边界**：HTTP 路由先过 connection 信任栅栏（缺服务回退回环校验）；状态落 `$DSH_HOME/session-context-config.json`（首次启动迁入 `context-profile.json` 并留 `.migrated`）。默认仅作用于根会话；未指派子代理可经 `inheritSubagents` 自动继承；**显式指派优先**（对外 Host 服务 `sessionContextProfiles` v1，详见 [`docs/host-profiles-and-subagents.md`](docs/host-profiles-and-subagents.md)）。
- 档位模型、数据与接口格式以 `README.md` 为准；本文只记代码与 git log 读不出的跨模块约定、硬约束与入口。

## 模块索引

按知识域分两份嵌套模块文档：Host 机制/坑、Client 面板/坑。根文档只留跨模块与全局内容。

| 模块 | 范围 | 文档 | 何时读 |
|---|---|---|---|
| Host 半边 | `src/index.ts`、`src/host/`、`src/baseline.ts`、`src/tool-guides.ts`、`src/types.ts` | [`src/host/AGENTS.md`](src/host/AGENTS.md) | 改档位解析/延迟/`tool_search`/上下文与段开关/注入消息/默认行为开关/人设/来源，或排查宿主侧不生效时 |
| Client 半边 | `src/client/` | [`src/client/AGENTS.md`](src/client/AGENTS.md) | 改配置面板/卡片/开关控件/chip/浮层，或调 UI 样式与槽位时 |

范围之外（`build/`、`scripts/`、`tests/`、包根清单）没有模块文档，知识都在本文档与「文档目录」列出的 `docs/`。

## 共享基础设施（vendored 副本）

五份**生成文件**由规范源同步生成并随包提交，**勿手改**（同步会覆盖，门禁会失败）：`build/preset-kernel.mjs`（稳定内核；`cp-` 前缀、单表即注在本包 `build/preset.mjs`）、`src/host/connection-fence.ts`（栅栏，回退 403）、`src/client/tokens.module.css`（`cp-` 字号变量块）、`tests/host-schema.mjs`（仅校验 `definition.output.schema`）、`scripts/test-reporter-quiet.mjs`（安静 reporter）。

配套门禁 `tests/shared-vendored.test.mjs` 校验头行 sha256（LF 归一）、禁 `--dsh-plugin-*` 与裸 `--fs-*` / `--font-boost`、`lib/client.js` 仅带 `cp-` 前缀。门禁读 `lib/`，跑 `pnpm test` 前先 `pnpm build`。

## 构建、安装与验证

构建形态（TS + tsdown）：`pnpm build` 产出 `lib/index.js`、`lib/client.js`（单文件 factory bundle，CSS Modules 编译进产物）、`lib/types/**`。**client 源码可多模块，产物必须单文件**；`lib/` **禁止入 git**。

```bash
pnpm install && pnpm build
node --check lib/index.js && node --check lib/client.js
pnpm exec tsc --noEmit

# 默认层（门禁 + 核心快测，门禁读 lib/，跑前先 build）
pnpm test

# 模块主题层（直读 src，无需先 build）
pnpm run test:tools / test:profiles / test:sections / test:channels / test:behaviors / test:baseline / test:client

# 全量（发版前：harness + tests/**）
pnpm run test:all

# 冒烟与离线脚手架（读 lib/）
node scripts/smoke.mjs
node scripts/harness.mjs
```

- **输出收敛**：`pnpm build`（`--logLevel warn`）与 `pnpm test`（安静 reporter）默认只打错误/失败与汇总；完整日志走 `build:verbose` / `test:verbose` / `test:all:verbose`。
- **测试分层**：29 份测试的主题映射与 smoke 注意事项见 [`docs/testing-and-diagnostics.md`](docs/testing-and-diagnostics.md)；增删测试文件时同步维护脚本并集。
- **安装与热重载**：`plugin_manager` 的 `install_bundle` 指向本目录（profile 装成 `link:`，同版本重装返 `already-installed`，更新先 `remove_bundle` 再 `install_bundle`），**以返回 `application: applied` 为生效判据**。
  - **Client bundle**：桌面 HMR 自动 stat-poll `lib/client.js`（build 后约 1s 重挂，主面板会关，重开即可），**禁止刷新页面**。
  - **Host 代码**：不自动热更（chokidar 忽略 `node_modules`），用 `plugin_manager` 的 `set_plugin` 对精确 entryId `include:session-context-config` 关→开（返回 `application: applied` 且 fiber 回 `active`）。
  - Windows pnpm `link:` junction 若被拼坏为 `profileDir\D:\...`，先确认 junction 指向本目录。

## 发版

仅在用户明确要求发布时执行，本包守三条纪律：
- 平时不动 `package.json` 的 `version`；发版按「修 bug 升 patch、加功能升 minor」，用户指定优先。
- 发布目标由 `publishConfig.registry` 钉住，不换成别的源。
- 不自行 `git push`、`npm publish`；改动先本地提交，发版先问用户。

## 关键文件（全局）

| 文件 | 职责 |
|---|---|
| `package.json` | bundle 清单；`dsh.client` 声明客户端注入（sidebar、layout）、`exports`、`publishConfig.registry` |
| `cordis.patch.yml` | 装载入口：仅 insert 一行 `session-context-config` |
| `build/` | 本地构建 preset（复刻 client factory 形态、平台基线 externals、CSS Modules 注入） |
| `tests/` | 直读 `src` 的单元测试 + `shared-vendored` 门禁 |
| `scripts/smoke.mjs` | happy-dom 逻辑/DOM 冒烟（加载 `lib/client.js`） |
| `scripts/gen-known-tools.mjs` | 从 DSH checkout `docs/tool-catalog.md` 生成 `src/host/known-tools.ts`（`DSH_SRC` 可覆盖） |
| `scripts/gen-dynamic-tools.mjs` | 生成 `src/host/dynamic-tools.ts`（仅收 `AgentToolRegistry` 十个工具，别扩表） |
| `scripts/scan-sections.mjs` | 静态扫 checkout `systemPrompt.section(...)`：`literal` / `const`（不随会话状态变）且讲工具用法的段必须进 `COMPANION_SECTION_MEMBERS`；读 `agentTeams`/`planState` 的模式驱动段默认不绑（已知例外 `team:policy` 与 `plan:policy` / `plan:status`）；`id` / `call` 与解析不出段名的要人工看（`pnpm scan-sections`） |
| `scripts/harness.mjs` | 离线激活脚手架（加载 `lib/client.js`） |
| `locale/*.json` | 仅包级 title/description（界面文案硬编码中文） |

## 约定

- 全文中文；代码标识符用英文。
- **命名**：包名 `dsh-` + kebab-case，行 id 去 `dsh-` 前缀；避开宿主已占词根 `profile` / `preset` / `mode`。
- **代码注释规范**：类/函数级注释写「职责 + 为什么这么设计」；行内只写单点约束与取舍；不写逐行翻译与过程记录。过时注释当场修正或删除；行内注释用中文。
- 单点约束写进注释，跨文件规则写进本文或模块/专题文档并互留锚点，同一约束不双份维护。
- 阶段成果自验通过时提交本地 git；不自行 push。

## 默认行为与跨模块契约

- **开关与默认值一律挂在档位（`ContextProfile`）下，不做全局配置**：全局开关既没有归属、也无法按会话区分，档位是用户唯一可见的配置面；唯一例外是 `tool_search`（延迟加载基础设施，不进档位表）。面板显示偏好（折叠态、「显示自动注入的条目」）存 `src/client/panel/prefs.ts`，不进档位。
- **同规则双端双份**：档位解析与三态落地在 Host（`src/host/tools.ts`）与 Client（`src/client/state/resolve.ts`）各一份，改一侧必改另一侧；共用纯常量 `src/tool-names.ts` / `src/tool-guides.ts` / `src/tokens.ts` 只放一处。
- **切换档位会重建工具表与前缀缓存**：改动行为时同步菜单确认话术。
- **工具状态落地优先走宿主执行宿主视图（`ctx.tools.setHosts`）**，`tool-exec-host` 在位时自动降级回 register/restrict 路径（详见 [`docs/host-tools-and-catalog.md`](docs/host-tools-and-catalog.md)）。
- **新会话 hero 行**：摊平 `.heroOptions` 归 `dsh-remote-web-ui` 独占；本插件仅在根元素自声明区号 30，不写 `.heroOptions` 或父层样式（详见 [`docs/dsh-web-ui.md`](docs/dsh-web-ui.md) §3.1）。
- **界面外观以 [`docs/dsh-web-ui.md`](docs/dsh-web-ui.md) 为准**（本包本地副本；与跨插件设计规范同步更新）。

## 添加或修改功能的标准流程

改「档位能配什么」时按表走完两侧：

| 加什么 | Host | Client | 文档/测试 |
|---|---|---|---|
| 档位开关（如八项默认行为） | `ContextProfile` + `DEFAULT_PROFILES` 六预设 + `normalizeProfile` | `contract/types.ts` `Profile` + `allOnProfile` + 卡片控件 | README + `tests/defaults.test.mjs` |
| 运行时上下文 | `CONTEXT_ORDER_NAMES`/`CONTEXT_ORDER_FALLBACK` + 同名空影子与 assemble 过滤 | `CONTEXT_SWITCHES` 中文名/说明 | — |
| 系统段 | 自动发现；**关段是「撤回」（保留条目、`text` 置空）**；新「无工具名配套段」登记进 `src/tool-guides.ts` | 需要命名时补 `SECTION_OPTIONS` 并标 `companion` | `tests/host.test.mjs` + `tests/sections.test.mjs` |
| 工具/组归类 | `constants.ts` + `known-tools.ts` / `dynamic-tools.ts` / `cua-tools.ts`（升级重跑 gen 脚本） | `translations.ts` 中文说明 | `tests/defaults.test.mjs` + `tests/catalog.test.mjs` |
| 注入消息来源 | 自动发现（`injected.ts`） | 面板按 kind 自动补行 | — |

## 全局危险区

- ⚠️ **禁止手改 profile**：不拷文件进 `node_modules`，不手改 `package.json` / `cordis.patch.yml`——统一走 `plugin_manager` 的 `install_bundle` / `remove_bundle`。
- ⚠️ **client bundle 自动热更，禁止刷新页面**：刷新属未定义行为、会刷崩 DSH；崩溃恢复点「重启」，**切勿点「禁用第三方插件、备份 profile patch 并重启」**（会停用全部第三方插件并改写 patch）。
- ⚠️ **`lib/` 禁止入 git；跑默认 `pnpm test` / smoke / harness 前必须先 `pnpm build`**；同一份 `src` 两次 build 必须字节一致。
- ⚠️ **客户端插件必须导出 `inject`，且槽位注册必须包 `ctx.slots.inject(slot, () => register)`**（裸 `register` 在冷启动声明方未激活时必抛错）。
- **单测绿 ≠ 运行时证据**（假 ctx 只证明在期望时机调用了期望服务，安装版真机行为以实测为准）；**`application: applied` 才是生效判据**。

## 排查会话记录与已知待优化

- 排查档位/通道是否生效：解码 `$DSH_HOME/sessions/**/session.v4.jsonl.zstd`（**多帧 zstd**，按 magic `28 b5 2f fd` 切帧逐帧解压），查看 `system` 长度、`user` 的 `source.kind` 与 `request/header` tools 数（判读口径见 [`docs/testing-and-diagnostics.md`](docs/testing-and-diagnostics.md)）。
- 已知待优化：UI 文案硬编码中文（未接 Client locale 服务，`locale/*.json` 只有包级标题）；用户可见限制以 `README.md`「已知限制」为权威。

## 文档目录

| 文档 | 角色 | 何时读 |
|---|---|---|
| `README.md` | 用户向说明 | 查档位字段、三态落地、数据格式与接口时 |
| `src/host/AGENTS.md` | Host 模块入口 | 改 Host 代码、查组件锚点与高危坑索引时 |
| `src/client/AGENTS.md` | Client 模块入口 | 改 Client 代码、查组件锚点与 UI 流程时 |
| `docs/host-tools-and-catalog.md` | Host 专题 | 改工具解析、延迟占位、`tool_search`、宿主视图、保留名、来源或目录枚举时 |
| `docs/host-profiles-and-subagents.md` | Host 专题 | 改 `sessionContextProfiles` 服务、子代理继承、预设迁移、fork 认亲或会话生命周期时 |
| `docs/host-prompts-and-channels.md` | Host 专题 | 改系统段撤回、配套段、人设双槽/独占接管、注入通道、附加规则或翻译链路时 |
| `docs/host-behaviors.md` | Host 专题 | 改八项「DSH 默认行为」开关实现时 |
| `docs/client-panel-and-chips.md` | Client 专题 | 改配置面板卡片、开关行、体量标签、chip 状态、吸顶页签或前端坑时 |
| `docs/testing-and-diagnostics.md` | 测试与诊断 | 增删测试/查 29 份测试归组、或离线解 zstd 会话记录时 |
| `docs/dsh-web-ui.md` | 设计语言与速查 | 改 UI、抄 DSH 样式、选槽位、查 token 与几何时 |
| `docs/design-principles.md` | 设计理念与升级复核 | DSH 升级后判定某项变化要不要跟、怎么跟时 |

## 本文档维护规则

- **核心判据与硬红线**：只记代码、git log、README 读不出的东西（为什么、坑、硬约束）。**过时比缺失更糟**，读到矛盾当场以代码为准修。删留只看判据，长度不是标尺。
- **编辑前预处理**：改哪一节先读该节现状，同义并入不新开；删条目前确认在别处有权威副本，证伪靠代码不靠印象。
- **记 / 不记**：✅ 设计为什么（含被否决方案）、回归坑、跨模块契约、不可复现资源、硬约束；❌ 方法名/行号、数值与协议标识（归代码常量注释）、流水账与 git log 可查元数据、临时状态。
- **坑条目格式**：高发硬约束用 `⚠️`，写「一句话断言根因 → 症状 → 根因 → 正解（+验证指针）」。
- **锚点三性**：新锚点须可 grep、唯一、稳定，写入前先验证。
- **模块拆分与文档体系**：模块局部内容默认进 `src/host/`、`src/client/` 模块文档或 `docs/` 专题；留根判据是「不动该模块的任务踩到会不会受伤」。README 面向用户，AGENTS/docs 面向开发。本仓不留历史任务书；载体改名/删除时 grep 全仓清死指针；「模块索引」与「文档目录」双向一致且写清动作触发词。
- **用户要求记录时**：先查重优先并入既有条目；❌ 类拒记并给替代落点；落位后回告改了哪份文件哪一条。
- **代码注释规范**是「约定」节的组成部分，维护文档时不得削弱。
- **质量自检**：交付前过「新会话 5 分钟测试」（构建安装 / 定位文档 / 危险区 / 验证方式）；抽查 3 个反引号锚点与 3 个文档指针；核对索引表与文件双向一致；合规与事实分开检查。

### 维护决策表

| 改动类型 | 更新? | 更新什么 |
|---|---|---|
| 加新功能 / 删功能 / 行为变化 | 要 | 对应模块/专题文档 + 本文「添加或修改功能」表（新维度）+ 必要时 README |
| 纯重构（行为不变） | 不要 | 代码自解释；仅锚点失效时修锚点 |
| 修 bug / 发现新坑 | 要 | 入对应专题/模块文档坑库；跨模块的入本文「全局危险区」；消化即删不留「已修」 |
| 改依赖 / 构建 / 安装 / 权限 | 要 | 本文「构建、安装与验证」与「全局危险区」 |
| 改发版纪律 / 包元数据 | 要 | 本文「发版」与 `package.json` |
| 改控件几何 / 菜单结构 / 槽位用法 | 要 | `docs/dsh-web-ui.md` |
| 新增/删除/改名文档 | 要 | 本文「模块索引」/「文档目录」双向改，grep 清死指针 |
| 读到文档与代码矛盾 | 要 | 当场以代码为准修，两侧同修 |
| DSH 升级 | 要 | 先按 `docs/design-principles.md` 判定，再复核机制断言（基线 `0.3.0-rc.4`）、同步本文与 `docs/dsh-web-ui.md` |
| 拿不准 | 先核实再定 | 查代码 / DSH 源码 / 问用户；仍无据才不记 |
