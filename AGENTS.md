# AGENTS.md — @jia-tools/dsh-session-context-config（上下文档位）

## 项目概述

DSH 的持久插件（bundle）：给新会话选择注入哪些工具、用哪段系统提示词。Host 做档位解析与装配，Client 在 Web UI 里出一个配置面板和两个切换 chip。

**权限与作用边界**：所有 HTTP 路由先过宿主 connection 信任栅栏（Host/Origin/浏览器会话认证；宿主无该服务时回退回环 Host 校验）；状态落 `~/.dsh/session-context-config.json`（新文件不存在时，首次启动把 `context-profile.json` 迁入并留成 `.migrated`；`DSH_HOME` 存在时以它为准）；工具/上下文/系统段档位默认只作用于根会话，未指派子代理可通过根档位的 `inheritSubagents` 开关自动继承；**显式指派优先**——对外 Host 服务 `sessionContextProfiles`（协议 v1）的 `assign(sessionId, profileId)` 把子代理显式指派到档位后，该子代理按此档位套用工具表、人设、段/上下文、通道过滤与附加规则，未开启继承的未指派子代理仍维持原状（`assign` 对 live 根会话直接拒绝并在写指派前抛 `SESSION_CONTEXT_INVALID_ARGS`，冷会话仍可预指派；同会话并发 assign 按调用序串行，release/LRU 淘汰取消在途套用并回收运行时）；服务另有同版增量方法 `setRootProfile(sessionId, profileId)` 写/清根会话 `sessions` 记录并立即套用 live 根 Agent（不改工作区默认档位、live 非根子代理拒绝；消费方按 `typeof service.setRootProfile === 'function'` 特性探测）；附加规则对未指派子代理沿 `parentSession` 跟随所属根会话的 `profile.baseline`，显式指派时用自己档位的 `baseline`；自动续轮、根面板 `live` 列表、`/api/session` POST 切档位（拒绝 live 非根子代理会话）、工作区默认档位与 fork 认亲仍只作用于根会话。

档位模型（三级状态表、四态取值与三态落地）、数据与接口格式，都已写在 `README.md`，本文不重复；本文只记代码与 git log 里读不出的约束和坑。

## 模块索引

按知识域分两份模块文档：Host 侧机制/坑、Client 侧面板/坑。根文档只留跨模块与全局内容。

| 模块 | 范围 | 文档 | 何时读 |
|---|---|---|---|
| Host 半边 | `src/index.ts`、`src/host/`、`src/baseline.ts`、`src/tool-guides.ts`、`src/types.ts` | [`src/host/AGENTS.md`](src/host/AGENTS.md) | 改档位解析/延迟/tool_search/上下文与段开关/注入消息/默认行为开关/人设/来源、或排查宿主侧行为不生效时 |
| Client 半边 | `src/client/` | [`src/client/AGENTS.md`](src/client/AGENTS.md) | 改配置面板/卡片/开关控件/chip/浮层、或调 UI 样式与槽位时 |

范围之外（`build/`、`scripts/`、`tests/`、包根清单）没有模块文档，知识都在本文档与「文档目录」列出的 docs。

## 共享基础设施（vendored 副本）

五份**生成文件**（全仓一份规范源，同步渲染后随包提交；勿手改——同步会覆盖，门禁会失败）：

| 文件 | 作用 |
|---|---|
| `build/preset-kernel.mjs` | 构建 preset 的稳定内核；`build/preset.mjs` 只写本包差异（`cp-` 前缀、单表即注） |
| `src/host/connection-fence.ts` | connection 信任栅栏（路由的 `guard()` 包一层 `fenceRequest`，回退 403） |
| `src/client/tokens.module.css` | 共享字号变量块，按 `cp-` 前缀生成 |
| `tests/host-schema.mjs` | 宿主 `tools.register` 的 **output schema** 方言镜像（`assertHostOutputSchema`）：给假 `tools.register` 用，只校验 `definition.output.schema` |
| `scripts/test-reporter-quiet.mjs` | 安静版 test reporter（`pnpm test` 默认挂它，只打失败明细 + 一行汇总） |

`tests/shared-vendored.test.mjs` 是配套门禁：头行 `@<sha256>` = 正文（LF 归一）内容哈希；CSS 里禁止 `--dsh-plugin-*` 与裸 `--fs-*` / `--font-boost`；`lib/client.js` 里只允许带 `cp-` 前缀的名字。门禁读 `lib/` 产物，`pnpm test` 前先 `pnpm build`。

## 构建、安装与验证

构建形态（TS + tsdown）：`pnpm build` 产出 `lib/index.js`（Host 单文件）、`lib/client.js`（浏览器 factory bundle，CSS Modules 编译进产物）、`lib/types/**`；`lib/` **禁止入 git**（`.gitignore` 已忽略，需要时 `pnpm build`；测试/smoke 加载的就是它，克隆/清理后先 build）。

**client 产物必须单文件，源码可多模块**：浏览器只服务 `dsh.client` 声明的入口，但源码在 `src/client/` 拆成多模块（contract/state/menu/panel/chips + apply.ts），由 tsdown 打成单文件 `lib/client.js`。改客户端源码后 `pnpm build` 即可，桌面自带 client HMR 会在约 1s 内自动重挂该 entry；不要刷新页面。

```bash
pnpm install && pnpm build
node --check lib/index.js && node --check lib/client.js
pnpm exec tsc --noEmit

# 默认层（门禁 + 核心快测）：harness（物化 lib/client.js 的 apply）+ shared-vendored 门禁（读 lib/，跑前先 build）+ 核心快测 host / channel-decisions / tokens / max-tokens-continue / sessions（读 src）
pnpm test

# 模块层：直读 src（不跑 harness、不读 lib/，无需先 build），改哪个主题跑哪个
pnpm run test:tools / test:profiles / test:sections / test:channels / test:behaviors / test:baseline / test:client

# 全量（发版前）：harness + tests/**
pnpm run test:all

# 逻辑/DOM 冒烟：happy-dom 里装一遍 lib/client.js，喂假快照渲染面板与两个 chip 并点击
node scripts/smoke.mjs

# 离线激活脚手架
node scripts/harness.mjs
```

`scripts/smoke.mjs` 的依赖（react/react-dom/happy-dom）来自本项目 devDependencies；它断言：触发器是 seat 结构、菜单行带 `aria-checked`、只有选中行有勾、会话头部菜单含状态块与确认块。CSS Modules 类名编译后带 `cp-` 前缀（确定性，见 `build/preset.mjs`），smoke 的类选择器与真机一致。**happy-dom 的 `window`/`document` 必须在 `require('react-dom')` 之前装成全局**：React 在模块初始化时用 `canUseDOM` 决定 `input` 事件走原生还是 IE9 polyfill，装晚了受控输入框的 `input` 事件不触发 `onChange`，模拟输入会静默不生效（断言看着绿，实际没驱动组件）。

输出收敛：`pnpm build`（tsdown `--logLevel warn`，干净构建零输出、警告与错误照常）与 `pnpm test`（安静 reporter，只打失败明细 + 一行汇总）默认安静；完整日志用 `pnpm run build:verbose` / `pnpm run test:verbose`（`test:verbose` 是默认层的 verbose 版，全量 verbose 用 `test:all:verbose`）。

**测试分层**：默认 `pnpm test` 跑**门禁层 + 核心快测**——门禁层（`scripts/harness.mjs` 按 loader 方式加载 `lib/client.js` 物化 apply + `tests/shared-vendored.test.mjs` vendored 哈希、CSS 变量前缀与产物名字的门禁，读 `lib/`）+ 核心快测（`host.test.mjs`、`channel-decisions.test.mjs`、`tokens.test.mjs`、`max-tokens-continue.test.mjs`、`sessions.test.mjs`，读 `src`）；因门禁读 `lib/`，跑前先 `pnpm build`；其余模块逻辑测试按主题分组，开发期改哪个主题跑哪个主题脚本，发版前用 `pnpm run test:all` 全量兜底（harness + `tests/**/*.test.mjs`）。主题脚本按各测试文件头注释的被测对象归组：`test:tools`（工具三态判定、延迟占位、执行视图与目录来源）= `host.test.mjs`、`reserved-tools.test.mjs`、`tool-view.test.mjs`、`catalog.test.mjs`、`sources.test.mjs`；`test:profiles`（内置预设、状态迁移、会话套档决策、显式指派服务与子代理继承历史）= `defaults.test.mjs`、`session-decision.test.mjs`、`sessions.test.mjs`、`profiles-service.test.mjs`、`profiles-apply.test.mjs`、`subagent-inherit.test.mjs`；`test:sections`（系统段迁移、人设独占判据与快照装配面）= `sections.test.mjs`、`routes.test.mjs`；`test:channels`（新 kind 默认拦截决策、已读指令去重与注入清单）= `channel-decisions.test.mjs`、`instructions.test.mjs`、`injected.test.mjs`、`routes.test.mjs`；`test:behaviors`（「DSH 默认行为」改写：ask 接管、截断续轮与工具参数引号错位修复）= `ask-shadow.test.mjs`、`max-tokens-continue.test.mjs`、`tool-args-repair.test.mjs`；`test:baseline`（附加规则契约结构与运行时、环境事实）= `baseline.test.mjs`、`baseline-runtime.test.mjs`；`test:client`（面板纯逻辑与翻译显示，其中 `translations.test.mjs` 是 Host 侧译文运行时）= `diagnostics.test.mjs`、`draft.test.mjs`、`prefs.test.mjs`、`sticky.test.mjs`、`tokens.test.mjs`、`tool-translations.test.mjs`、`translations.test.mjs`。跨主题重复列出只有一处：`routes.test.mjs`（快照干跑同时含段/上下文与通道数据）在 `test:sections` 与 `test:channels` 各一份；门禁文件 `shared-vendored.test.mjs` 不归任何主题脚本，只走默认层与 `test:all`。主题脚本直读 `src/`（Node 类型剥离），不跑 harness、不读 `lib/`，无需先 build——已核实除门禁文件外没有测试文件引用 `lib/`。全部脚本的文件并集须恒等于 `tests/**/*.test.mjs`（现 29 份），增删测试文件时同步改对应脚本。

**装到 profile**：`plugin_manager` 的 `install_bundle` 指向本目录。profile 里装成 `link:`，所以改文件即时生效、不需要重装。**client bundle 有自动热更**：桌面 boot 图里有 `@deepseek-ai/dsh-client-hmr`（HMR 事件走 `/plugins/events` SSE），Host 按固定间隔 stat-poll `lib/client.js` 的 mtime/ctime/size，变化即推 `rebuilt` 帧重挂该 entry——`pnpm build` 后约 1s 新前端自动出现，**不需要刷新或重启**（改动期间本插件的主面板会因 entry 重挂而关闭，重新打开即可）。**Host 侧不会自动更新**：Host HMR 的 chokidar watch 忽略 `**/node_modules`，link: 安装的源码目录不被 watch，`lib/index.js` 改动要走下面的 `set_plugin` 关→开或重启。**不要刷新页面**：刷新属未定义行为，会刷崩 DSH（偶尔能加载新 bundle）。崩溃恢复用错误对话框的「重启」（会重新 collect 快照），**不要点「禁用第三方插件、备份 profile patch 并重启」**（会停用全部第三方插件并改写 patch）。同版本重复安装会返回 `already-installed`，要更新得先 `remove_bundle` 再 `install_bundle`（或先改 `package.json` 的 version）。安装结果以返回里的 `application: applied` 为准。

**Host 侧热重载（不重启 app）**：`plugin_manager` 的 `set_plugin` 对运行中的行执行关→开（`enabled:false` 再 `true`）；target 必须是 exact entryId `include:session-context-config`（用行 id 本身会得 `unknown-plugin`），返回 `application: applied` 且 `list_plugins` 里 fiberPhase 回 `active` 即新 Host 已加载。**Windows pnpm junction 坑**：link: 安装后 profile node_modules 里的 junction 目标可能被拼坏（`profileDir\D:\...`），bundle 解析报错；先确认 junction 指向本目录再排查装载。不要手动往 profile 的 node_modules 拷文件，也不要改 profile 的 `package.json` / `cordis.patch.yml`。

## 发版

**仅在用户明确要求发布时走**，本仓库只保三条纪律：

- 平时不动 `package.json` 的 `version`；发版时按「修 bug 升 patch、加功能升 minor」，用户指定优先。
- 发布目标由 `publishConfig.registry` 钉住（随包走），不要换成别的源——缺这个字段时 npm 会按执行环境的默认 registry 发，目标不可控。
- 不自行 `git push`、不自行 `npm publish`：改动先落到本地提交，要发版先问用户。

## 关键文件（全局）

| 文件 | 职责 |
|---|---|
| `package.json` | bundle 清单；`dsh.client` 段声明客户端注入（sidebar、layout），`exports` 决定宿主能取到哪些子路径；`publishConfig.registry` 钉住发布目标 |
| `cordis.patch.yml` | 装载入口：只 insert 一行 `session-context-config` |
| `build/` | 本地构建 preset：复刻官方 client 产物契约（client factory 形态、平台基线 externals、CSS Modules 编译与样式注入）并做基线校验 |
| `tests/` | 直读 `src` 的单元测试（宿主侧装配与解析、状态迁移、快照形状、客户端纯函数）；按主题分层（默认层为门禁 + 核心快测，另有七个主题脚本，映射见上文「测试分层」），文件清单以 `tests/` 目录为准且并集须恒等于 `tests/**/*.test.mjs` |
| `scripts/smoke.mjs` | 逻辑/DOM 冒烟：happy-dom 里装一遍 `lib/client.js`，喂假快照渲染面板与两个 chip 并点击；覆盖「+ 新建档位」悬停下拉与预设复制、默认行为卡八个开关（含 `ask_user_question` 等待改写行的秒数输入）、附加规则七项与默认行为卡的卡头结构、卡片与工具组卡的折叠态（含本地显示偏好）、「显示自动注入的条目」开关（收起后配套段行消失、草稿不变） |
| `scripts/gen-known-tools.mjs` | 从 DSH checkout 的 `docs/tool-catalog.md` 生成 `src/host/known-tools.ts`（`DSH_SRC` 可覆盖 checkout 路径） |
| `scripts/gen-dynamic-tools.mjs` | 从官方工具目录章节 + web-app preset 声明生成 `src/host/dynamic-tools.ts`（按 Agent 放行工具的静态定义与 preset 归属，工具目录补读的兜底；`DSH_SRC` 可覆盖 checkout 路径）。**白名单只收 `AgentToolRegistry` 的那十个工具**，普通工具 preset 枚举本来就有，别扩表 |
| `scripts/scan-sections.mjs` | 扫 DSH checkout 的 `systemPrompt.section(...)` 注册点，输出「段名 / `text` 取值形态（字面量、常量、函数…）/ 读了哪些状态 / 位置」候选表。DSH 升级或新装插件后跑一次，用来发现漏登记的配套段：**`literal` / `const`（不随会话状态变）且讲工具用法的段必须进 `COMPANION_SECTION_MEMBERS`**；读 `agentTeams`/`planState` 的是模式驱动段，默认不绑工具（已定案例外见成员表：`team:policy` 与 `plan:policy` / `plan:status`）；`id` / `call` 与解析不出段名的要人工看那一处。`pnpm scan-sections` |
| `scripts/harness.mjs` | 离线激活脚手架：按 loader 方式加载 `lib/client.js`，验 id/槽位注册/样式注入/inject face |
| `locale/*.json` | 仅包级 title/description；**界面文案是硬编码中文，没走 locale 服务** |

Host 与 Client 的文件级清单在各模块文档的组件锚点表。

## 约定

- 全文中文；代码标识符用英文。
- **命名**：包名 `dsh-` + kebab-case，`cordis.patch.yml` 的行 id 是包名去掉 `dsh-` 前缀；`profile`（部署档案 `$DSH_PROFILE`）、`preset`（模型/agent 预设）、`mode`（会话头部的「模式」）都是宿主已占的词，不要拿来当词根。
- **代码注释规范**：类/函数级注释写「职责 + 为什么这么设计」；行内只写这一处代码读不出的单点约束和取舍；不写逐行翻译、不写「从哪拆来的/以前怎样」这类过程记录。注释过时比没有更糟——读到与代码矛盾的注释当场以代码为准修或删。行内注释同样用中文。
- 单点约束写进注释，跨文件规则写进本文档（或模块文档）并互留锚点，同一约束不双份维护。
- 本目录已是 git 仓库（origin 指向 GitHub）；提交时机是「阶段成果自验通过」时，而不是改完就提。不要自行 push（发版纪律见本文「发版」）。

## 默认行为与跨模块契约

- **开关与默认值一律挂在档位（`ContextProfile`）下，不做全局配置**：面板编辑的是档位草稿，Host 按会话所属档位解析；顶层 state 只保留 `lastUsedId`（无工作区时的兜底）、`lastUsedByWorkspace`（每工作区默认档位）、`sessions` / 顶层 `baseline` 兜底这些结构。档位是用户唯一可见的配置面，全局开关既没有归属、也无法按会话区分。唯一例外是 `tool_search`：它是延迟加载机制的基础设施，由 `planFor` 自动注入/隐藏，不做档位开关（见 Host 文档）。面板的**显示偏好**（卡片/工具组折叠态、「显示自动注入的条目」）也不进档位——它们只改面板呈现，存 `src/client/panel/prefs.ts`，跨设备/清缓存即回到默认。
- **同规则双端双份**：档位解析与三态落地在 Host（`src/host/tools.ts`）与 Client（`src/client/state/resolve.ts`）各一份，改一侧必改另一侧；面板显示的四态必须与 Host 实际落地一致。
- **切换档位会重建整个工具表与前缀缓存**：面向用户的确认话术写在菜单里，改这段行为时同步它。
- **工具状态落地优先走宿主执行宿主视图（`ctx.tools.setHosts`）**：模型声明/查找/执行取定义都经过它，正常路径不再往 agent 作用域注册延迟占位，所以同层 `include()` 的 `cua_run_code` 也能延迟/关闭。检测到 `tool-exec-host`（`ctx.get('toolExecHosts')`）时自动降级回旧的 register/restrict 路径并撤掉视图，避免覆盖远端执行所需的 `resolveHost`；降级下拦不住的同作用域 own 贡献记进 `unmodifiable`，`/api/state` 的 `toolState`/`readonlyReason` 与 `/api/session` 标只读，面板顶部出「工具状态拦截已降级」卡、行下写原因。机制与边界见 Host 文档「工具状态落地分两条路径」。
- **新会话 hero 行**：摊平 `.heroOptions` 归 `dsh-remote-web-ui` 独占；跨界区号本插件在自己根元素上自声明（`menu.module.css` 给 hero 槽里的 seat 定默认区 30），槽位 `order` 只定同区内先后，不写 `.heroOptions` 或父层样式——多个插件各改一层会互相踩（完整契约见本包 `docs/dsh-web-ui.md` §3.1 与 Client 文档坑「新会话行的插件选项位置」）。
- **界面外观以 `docs/dsh-web-ui.md` 为准**：它是仓库根 `_docs/dsh-web-ui.md` 的同步副本，改设计语言先改根文档、再同步回本地副本，不要只改一侧。

## 添加或修改功能的标准流程

改的是「档位能配什么」时，按类型走完这两侧，漏一侧就会出现「面板能选、Host 不认」或反之：

| 加什么 | Host | Client | 文档/测试 |
|---|---|---|---|
| 档位开关（如八个默认行为开关） | `ContextProfile` 字段 + `DEFAULT_PROFILES` 六个预设 + `normalizeProfile` 默认值 | `contract/types.ts` 的 `Profile` + `allOnProfile` + 对应卡片控件 | README 的档位字段说明 + `tests/defaults.test.mjs` |
| 运行时上下文 | `CONTEXT_ORDER_NAMES`/`CONTEXT_ORDER_FALLBACK` 常量 + 关闭时的同名空影子与 assemble 过滤 | `CONTEXT_SWITCHES` 的中文名/说明 | — |
| 系统段 | 无需登记（自动发现）；受保护段走专用开关；配套段（`tool:*` / `mcp:<server>` 及 `COMPANION_SECTION_MEMBERS` 里的段）强绑定来源状态，自动隐藏、不单独配置。**关段是「撤回」（保留条目、`text` 置空），不是从装配里删掉**——宿主把省略读作维持原状，删了撤不回已提交的段（见 Host 文档的坑）。新增「段名不带工具名」的配套段要登记进 `tool-guides.ts` 的成员表（漏登记由段来源检测与 `pnpm scan-sections` 提示） | 需要在面板命名时补 `SECTION_OPTIONS` 并标 `companion`（配套段列成只读行 + 绑定明细） | `tests/host.test.mjs` 的成员表、成员展开与名字口径用例；`tests/sections.test.mjs` 的撤回语义用例 |
| 工具/组归类 | `constants.ts` 组表 + `known-tools.ts` / `dynamic-tools.ts` + `cua-tools.ts`（CUA 静态定义；宿主升级后重跑 `pnpm gen-known-tools` 与 `pnpm gen-dynamic-tools`） | `translations.ts` 中文说明 | `tests/defaults.test.mjs` 的组快照、`tests/catalog.test.mjs` 的 CUA 静态补行 |
| 注入消息来源 | 自动发现（`injected.ts`）；无需登记 | 面板按 kind 自动补行 | — |

新增/修改面板视觉一律按 Client 文档的「添加或修改 UI 的标准流程」。

## 全局危险区

- ⚠️ **不要手改 profile**：不手动往 profile 的 `node_modules` 拷文件，也不改 profile 的 `package.json` / `cordis.patch.yml`——装载、卸载、更新走 `plugin_manager` 的 `install_bundle` / `remove_bundle`。
- ⚠️ **client bundle 自动热更，不要刷新页面**：`pnpm build` 后约 1s 新前端自动出现；刷新是未定义行为，禁止作为验证手段。Host 代码不自动热更，只能 `set_plugin` 关→开或重启。
- ⚠️ **`lib/` 禁止入 git；改 `src` 后跑 smoke/harness 前必须先 `pnpm build`**：否则测到旧产物或报模块找不到。产物必须可重复（同一份 src 两次 build 字节一致）。
- ⚠️ **客户端插件必须导出 `inject`**：漏掉时该 entry 激活失败；真正回滚 profile 的是桌面崩溃恢复对话框的「禁用第三方插件」动作。
- ⚠️ **槽位注册必须包 `ctx.slots.inject(slot, () => register)`**：裸 `register` 在冷启动（声明方尚未激活）时抛错 → 该 entry fiber failed。
- **单测绿 ≠ 运行时证据**：假 ctx 只证明「在期望时机调用了期望服务」；安装版真机行为以实测为准。
- **`application: applied` 才是生效**：安装/启停结果里的 `changed`、日志、进程都在，但不等于是新 bundle。

## 排查会话记录（通道/档位是否生效）

解码 `$DSH_HOME/sessions/**/session.v4.jsonl.zstd`（多帧 zstd，切帧规则见下），打印：session 头、该会话在 `session-context-config.json` 里的档位（prompt override、sections off、channels off、contexts off、baseline）、每个 step 的 system 文本长度、user 消息的 `source.kind`、`request/header` 的 tools 数量。

判读口径：

- `system (empty)` = 人设段为空、附加规则全关、其它 system 段也全关/全空；非空看字符数与预览。
- `user time-context` 出现 = 时间采样没被过滤；`agent-instructions` 出现 = 工作区指令没被过滤。两者同时出现/缺失可以区分「配置没生效」和「某条通道的过滤器顺序不对」。
- `request/header tools=0` = 工具全被隐藏，说明档位确实应用到了该会话。
- 会话文件是**多帧 zstd**（每次追加新起一帧），Node 的 `zstdDecompressSync` / `createZstdDecompress` 只解第一帧；按 magic `28 b5 2f fd` 切帧后逐帧解压。别被「解出来只有 200 字节的 session 头」骗成日志为空。

## 已知待优化

- UI 文案硬编码中文，没走 Client locale 服务；`locale/*.json` 只有包级标题。
- 用户可见的限制（fork 认不出来源、自动发现的边界、kind 与段开关按档位生效、工作区指令只能整组关、新建下拉的模板来源）以 `README.md`「已知限制」为权威，本文不复述；机制成因见 `src/host/AGENTS.md`。

## 文档目录

| 文档 | 角色 | 何时读 |
|---|---|---|
| `README.md` | 用户向说明 | 查用户可见的档位字段、三态落地、数据格式与接口时 |
| `src/host/AGENTS.md` | Host 模块文档 | 改 Host 机制、排查宿主侧不生效时 |
| `src/client/AGENTS.md` | Client 模块文档 | 改面板/chip/样式、走 UI 流程时 |
| `docs/dsh-web-ui.md` | 知识笔记 + 事实速查（根 `_docs/dsh-web-ui.md` 的同步副本） | 改 UI、抄 DSH 样式、选槽位、查 token 与几何时 |
| `docs/design-principles.md` | 设计理念与升级复核判据（只记「怎么决定」，不记代码） | DSH 升级后判定某项变化要不要跟、怎么跟；判「这个功能该不该由插件做」时 |

## 本文档维护规则

- **核心判据**：只记代码、git log、README 里读不出的东西（为什么、坑、硬约束）。**过时的文档比没有更糟**：读到与代码矛盾的断言，当场以代码为准修正。删留只看判据，长度不是标尺。
- **记**：设计决策的「为什么」（含被否决的方案）、回归坑（症状→根因→正解+验证指针）、跨模块契约与同步要求、不可复现资源（checkout 路径、profile 位置、junction 脚本）、每次都要遵守的硬约束。**不记**：方法名/行号、数值与协议标识（指向常量与源码，不抄值）、流水账与 git log 可查元数据（完成日期、版本快照、提交哈希）、进行中的临时状态。
- **坑条目格式**：一句话断言根因（高发的硬约束用 ⚠️），下写「症状→根因→正解（+验证指针）」。
- **锚点三性**：新锚点必须可 grep、唯一、稳定（slot key、checkout 路径、错误码这类），写入前先验证。
- **模块拆分**：模块局部内容（该模块的设计要点、坑库、流程、组件表）**出现即写进对应模块文档**，不等根文档膨胀；根只留所有任务都需要的内容。判据是「不动这个模块的任务，踩到这条会不会受伤」：会→根，不会→模块文档。模块按知识域归组，不与目录一一对应；本文件顶部索引表与模块文档双向一致（加/删/改名同步改行），索引表后保留「范围之外=无模块文档」的兜底声明。
- **构建常驻、发版只留纪律**：构建/安装/热重载/真机验证是每次改码都要用的，**留根**；发版是低频且只在用户要求时走，本仓库只留「何时发、怎么记版本、不自行 push」三条纪律。
- **README 与 AGENTS 分工**：README 面向使用者（能力、怎么开、数据格式、接口）；根 AGENTS 面向开发（跨模块约定、构建与安装、危险区、诊断入口）；模块文档面向单模块改造；docs 面向按步骤执行的低频操作。新机制先写对应模块文档；只有使用者会直接接触的行为、配置或接口才写 README，且 README 不展开内部判据（如 `deriveMessages` 的 surface 语义）。
- **文档体系与指针纪律**：本仓没有活计划，任务目标与进度不进文档（若临时建，验收后归档下放并删除，不留历史任务书）。载体分工按上一条；任何载体改名/删除/归档时 grep 全仓清理指向它的指针，活文档不指向临时任务文档，「模块索引」与「文档目录」的行都写「何时读」而不是「需要时」。
- **用户要求记录时**（「记下这点」「以后不要再犯 X」）：按判据落位，先查重、优先并入既有条目；❌ 类内容拒记并说明替代落点；落位后回告改了哪份文件、哪一条。
- **质量自检**：改完过「新会话 5 分钟测试」——只读文档能否 (a) 完成构建与安装 (b) 找到改动落点对应的文档 (c) 说出全局危险区 (d) 知道怎么验证。再抽查 3 个反引号锚点能 grep 命中、3 个文档指针目标存在；已拆分时检查索引表每行指向存在的文件、每个模块文档都在索引里、所有任务都需要的警告仍在根。
- **拿不准**：先核实（读代码、查 DSH 源码、问用户），核实后仍无依据才不记。
- **代码注释规范**是「约定」节的组成部分，维护本文档时不得丢失或削弱。

### 维护决策表

| 改动类型 | 更新? | 更新什么 |
|---|---|---|
| 加新功能 / 删功能 / 行为变化 | 要 | 对应模块文档 + 根文档「添加或修改功能」表（新维度）+ 必要时 README |
| 纯重构（重命名、拆函数），行为不变 | 不要 | 代码自解释；仅当文档锚点失效时修锚点 |
| 修 bug / 发现新坑 | 要 | 按归属进模块文档坑库；跨模块的进根「全局危险区」；坑被修复消化就删条目，不留「已修」 |
| 改依赖 / 构建 / 安装方式 / 权限 | 要 | 根「构建、安装与验证」与「全局危险区」 |
| 改发版纪律 / 包元数据 | 要 | 本文「发版」与 `package.json` 的 `version` / `publishConfig` |
| 改控件几何 / 菜单结构 / 槽位用法 | 要 | `docs/dsh-web-ui.md`（权威源在根 `_docs/`，先改根再同步回本地副本） |
| 新增/删除/改名文档（模块或 docs） | 要 | 根「模块索引」与「文档目录」双向改，grep 清死指针 |
| 读到文档与代码矛盾 | 要 | 当场以代码为准修正，两侧同修 |
| DSH 升级 | 要 | 先按 `docs/design-principles.md` 的复核清单逐条判定「要不要跟、怎么跟」，再按判定结果复核机制类断言（基线 0.3.0-rc.4）、同步本插件文档与 `docs/dsh-web-ui.md` |
| 拿不准 | 先核实再定 | 查代码 / DSH 源码 / 问用户；核实后仍无依据才不记 |
