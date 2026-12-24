# AGENTS.md — Client 半边（配置面板与两个 chip）

覆盖：`src/client/**`。跨模块约定与构建/热重载见 [`../../AGENTS.md`](../../AGENTS.md)；Host 半边见 [`../host/AGENTS.md`](../host/AGENTS.md)；设计 token、几何与槽位源码地图见 [`docs/dsh-web-ui.md`](../../docs/dsh-web-ui.md)。

详细面板交互、开关语义、体量标签、吸顶页签与完整坑库见 [`docs/client-panel-and-chips.md`](../../docs/client-panel-and-chips.md)。

## 组件锚点

| 文件 | 职责 |
|---|---|
| `src/client/index.ts` | 浏览器入口：只导出 `inject` / `apply` |
| `src/client/apply.ts` | 唯一跨域装配点：四个槽位注册；hero/session 槽位以 `inject` face 传入 `sessionId` |
| `src/client/contract/` | 域间共享类型（纯 type） |
| `src/client/state/` | store/订阅 hooks、`diagnostics.ts`（装载自检判据）、`resolve.ts`（档位解析，与 Host 同规则双份） |
| `src/client/menu/` | 浮层/席位原语 + `menu.module.css`；分段选择复用宿主 `ui-primitives` 的 `SegmentedControl` |
| `src/client/panel/` | 配置面板：`ConfigPanel.ts`、`ProfileTabs.ts`、`cards.ts`（`ConfigCard`/`CardToggle`/`PolicyRow`）、`group-cards.ts`、`options.ts`、`draft.ts`、`prefs.ts`（localStorage 显示偏好）、`sticky.ts`、`PreviewDialog.ts`、`ToolDescription.ts`、`translations.ts`、`tool-language.ts`、`panel.module.css` |
| `src/client/chips/` | 新会话 chip（`conversation.hero.options`）、会话头部 chip（`conversation.session.header.actions`）、共用 picker |
| `src/client/tokens.module.css` | **生成文件**：`cp-` 字号变量块（勿手改） |

## client bundle 契约（本地副本）

- **模块表三层**：① 平台种子表 `PLATFORM_MODULES`（含 `@deepseek-ai/dsh-client-ui-primitives` 等固定包，`require` 第一跳命中）→ ② graph 行（`dsh.client` + `exports["./client"]`，跨包需列 `dsh.client.external`）→ ③ 包内 `require.async` 局部 chunk。
- **`dsh.client` 四字段**：`platform: 'web'`；`inject` 为包名预取边（服务注入仍看入口导出 `inject`）；`external` 仅管模块表请求；`immediately: true` 启动期预取。
- 本项目组件保持自绘（已对齐几何并有 smoke 验证）；新组件可直接 import `ui-primitives`，禁止 require 表外依赖（如 `clsx`）或内部子路径。

## 高危硬约束速查（详情见 [`docs/client-panel-and-chips.md`](../../docs/client-panel-and-chips.md)）

- ⚠️ **session 作用域槽位的 `inject` 必须收位置参数 `(sessionId) => ...`**，禁止读 `ctx.sessions`（不在 `inject` 名单内会静默返回 `null`）。
- ⚠️ **吸顶判定钉住位置是内容盒顶边**（外框顶边 + `borderTopWidth` + `paddingTop`，留 1px 容差）；**遮罩挂在自带底色的 `.profileTabs` 轨道柔光上**，勿用绝对定位 `::before` 或期望 `box-shadow` 盖住自身。
- ⚠️ **消息卡在 flex column 里必须 `flex: none`**；**折叠正文用 `hidden` 必须显式写 `[hidden] { display: none }`**（作者样式会压过 UA 规则）。
- ⚠️ **hero 行禁止选 `.heroOptions` 或父层**：摊平归 `dsh-remote-web-ui`，本插件只在根元素自声明区号 30、槽位 `order: 10`。
- **行内开关一律放行首（左）**、与展开按钮拆开；全圆轨道配 `corner-shape: round`；卡级开关用 `PolicyRow` 放正文首行（不放卡头）；`profile.channels` 写显式 `'on'`/`'off'`（不删键）；体量标签统一 `约 N token`（`src/tokens.ts`）。
- **宿主类名带哈希禁当选择器**；弹层定位 `useLayoutEffect` 同值须 bail 防死循环；`cordis_inspect` 的 `Slots.listSubTree` 有 input 校验 bug，查槽位直接读宿主源码。

## 添加或修改 UI 的标准流程

1. 先读 [`docs/dsh-web-ui.md`](../../docs/dsh-web-ui.md) 确认槽位、token、几何与源码地图。
2. 改 `src/client/`（样式在 `panel/panel.module.css` 与 `menu/menu.module.css`，编译后 `cp-` 前缀；两处 chip 复用 `menu/seat.ts`）。
3. `pnpm build && node scripts/smoke.mjs`；通过后再做视觉核对。
4. client HMR 自动重挂（**禁止刷新页面**）；视觉事实变化时同步 [`docs/dsh-web-ui.md`](../../docs/dsh-web-ui.md)。

## 本文档维护

判据、记/不记清单、维护决策表见 [`../../AGENTS.md`](../../AGENTS.md)「本文档维护规则」。详细设计要点与新坑落 [`docs/client-panel-and-chips.md`](../../docs/client-panel-and-chips.md)，本文只留锚点与高危索引。
