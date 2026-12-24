# DSH Web UI 样式与接入速查

> **本文是权威源（仓库根 `_docs/dsh-web-ui.md`）**。各插件的 `docs/dsh-web-ui.md` 是同步副本，供子项目独立 checkout 时自足；改设计语言先改本文，再把改动同步到副本，两边内容必须一致。文中「本项目」指先例插件 `dsh-session-context-config`（`.cp-*` 是它的 CSS 前缀，`panel.module.css` / `menu.module.css` 等文件名同属它）。

改本插件的界面、抄宿主样式、挑槽位之前读这篇。内容来自对 DSH 源码（`packages/client/*`）的核对，用于**对齐外观**，不是 DSH 官方 API 承诺。

## 0. 先记住五条

1. **类名不可当契约**：DSH 的组件样式走 CSS Modules，产物类名带哈希（例如 `.heroOptions` 编译后是 `an3WzG_heroOptions`，逐版本变化）。能稳定用的只有 **设计 token（`--dsw-*`）** 和 **槽位锚点 `[data-slot="<slot key>"]`**。
2. **宿主 `ui-primitives` 可以 import**（实证修正，旧断言「拿不到」不成立）：它是平台种子词——`packages/client/web/src/platform.ts` 的 `PLATFORM_MODULES` 含该行，`require` 第一跳命中种子表——任何 client bundle（含本项目手写 `client.js`）都能拿到 `Menu`、图标、`Tooltip`、`Checkbox`、`SegmentedControl` 等。本项目组件仍是自绘（历史设计、已验证），不是拿不到；真正拿不到的是表外 specifier（见第 7 节）。
3. **本文数值是抄写值**：真正的源头是 DSH 源码（第 6 节源码地图）。宿主升级后如果观感不对，先回源码复核，再同步本文与对应的 `*.module.css`。
4. **全圆角必须显式退出 superellipse，实心色块禁用 `#fff`**：`corner-shape.css` 给 `*` 套了 `superellipse(1.5)`，`border-radius: 50%` / `999px` 这类不封顶圆角必须在**同一规则里**配 `corner-shape: round`，否则胶囊两端被方化、圆点变超椭圆（宿主有 `ui-theme/tests/corner-shape-styles.client.spec.ts` 全量扫 `packages/`，**插件不在覆盖内、必须自查**）。实心状态色块上的文字用 `--dsw-alias-bg-layer-3` 或 `--dsw-alias-label-primary-foreground`（随主题翻转），抄 `#fff` 深色主题下必错。细节见 2.5。
5. **页面组件与样式文件配套同名**：一个页面/行组件和它的 CSS Module 用同一个基名——`config-page.tsx` + `config-page.module.css`、`failed-attempt-row.tsx` + `failed-attempt-row.module.css`；不要用 `page.tsx` / `row.tsx` 配 `style.module.css` 这类通用名。原因不止可读性：构建后的样式注入 tag 取「包名 + CSS 文件名」，不同目录的同名文件共用同一个 `<style>` key；注入器遇到同 key 会按文本更新，于是两张表互相覆盖（后求值的改写前一张），样式归属随加载顺序漂移（实测：配置页与失败行两张表都叫 `style.module.css`，配置页样式被整段顶掉）。新增页面时先按页面名建配套样式文件，页面改名时样式文件跟着改。

## 1. 设计 token（可直接用在我们的 CSS 里）

全部由 `body` 上的浅/深色主题切换，**不用自己写两套颜色**（深色由 `body[data-ds-dark-theme]` 重绑定）。

| 用途 | 变量 | 浅色取值 |
|---|---|---|
| 圆角 | `--dsw-radius-xs / sm / md / lg / xl / panel` | 4 / 8 / 12 / 16 / 20 / 28 px |
| 主文字 | `--dsw-alias-label-primary` | neutral-bluish-1000 |
| 次文字 | `--dsw-alias-label-secondary` / `-tertiary` | 700 / 600 |
| 说明文字 | `--dsw-alias-label-caption` | neutral-bluish-400 |
| 禁用文字 | `--dsw-alias-label-quaternary` | **无定义**（全 UI 源码只被引用、无赋值，实际等于继承；与 `fill-tsp-secondary` 同类） |
| 菜单图标 | `--dsw-alias-menu-icon` | neutral-bluish-800 |
| 悬停底色 | `--dsw-alias-interactive-bg-hover` | `rgba(38,49,72,.06)` |
| 按下底色 | `--dsw-alias-interactive-bg-active` | `rgba(38,49,72,.1)` |
| 危险悬停 | `--dsw-alias-interactive-bg-hover-danger` | 淡红 |
| 描边 | `--dsw-alias-border-l1 / l2 / l3 / l4` | 由浅到深；`l3` 用于深色菜单描边 |
| 状态色 | `--dsw-alias-state-success/error/warn/idle-primary` | 绿 / 红 / 琥珀 / 灰 |
| 品牌色 | `--dsw-alias-brand-primary` | deepseek 主色 |
| 浮层填充 | `--dsw-menu-surface-fill` / `--dsw-specific-menu` | 浅色 70% 不透明（`rgba(252,253,254,.7)`），深色 64% |
| 浮层模糊 | `--dsw-menu-backdrop-filter` | `blur(40px) saturate(150%)` |
| 浮层阴影 | `--dsw-elevation-prominent` | `0 0 0 .5px stroke` + 两层极淡柔影 |
| 侧栏底色 | `--dsw-specific-sidebar-fill` | 浅灰 |

两条使用规则：

- **阴影依赖缝合变量**：`--dsw-elevation-*` 里的那圈 0.5px 描边读的是 `--dsw-elevation-stroke-color`。宿主菜单会在卡片上把它重绑成 `--dsw-alias-border-l1`（深色主题用 `l3`）。自己画浮层时要照做，否则描边色会继承到别处。
- **高层级表面不画 border**：宿主的做法是 `border: 0` + elevation 阴影自带描边，避免描边占布局。

宿主自带的 alias token 也能用检查工具拿：`cordis_inspect_query` 的 Client `Theme.listTokens`（这个通道可用；`Slots` 那个有 input 校验 bug：无论传什么都报 `"input" must be an object`，查槽位结构直接读宿主源码）。

## 2. 控件几何（抄自宿主，用来对齐观感）

> 表里的字号 / 行高是**标准档（界面字号 14–15px）的设计值**，且是宿主抄写值。代码里小字号只有四档，按信息层级取：**11** = 角标/计数/代码片段/标签胶囊，**12** = 辅助说明与元信息（描述、提示、状态行、工具名、分组标题、时间），**13** = 正文与行标题，**14** = 输入框与按钮文字；原先 10px 的并入 11 或 12，不再出现 10px。实现一律写 `font-size: var(--<前缀>-fs-N, Npx)`、行高写 `calc(Npx + var(--<前缀>-font-boost, 0px))`，16px 以上的标题用 `calc(16px + var(--<前缀>-font-boost, 0px))`。变量块是**生成文件** `src/client/tokens.module.css`（规范源在根仓 `_shared/css/tokens.css`，同步时按包加前缀）；规则原文与理由见下面 2.0。

### 2.0 字号响应（全插件统一）

字号随设置里的界面字号 `--dsh-content-font-size`（标准 14px）缩放。14/15px 用各控件的设计字号；用户调到更小，用户字号是上限（允许低于 11/12 的设计下限）；调到更大，按 `max(0, 用户字号 - 15px)` 的增量上调。

**变量块是生成文件，不要手写进插件的 CSS**：规范源在根仓 `_shared/css/tokens.css`（**不带前缀**，块内自洽），同步脚本按 `_shared/manifest.json` 里的每包前缀生成 `src/client/tokens.module.css`，随包提交。规范源长相如下（下面以 `dsh-me` 为例，其它包把自己的前缀替换进去；生成文件的变量名形如 `--<前缀>-font-boost` / `--<前缀>-fs-11..14`）：

```css
body {
  --dsh-me-font-boost: max(0px, calc(var(--dsh-content-font-size, 14px) - 15px));
  --dsh-me-fs-11: min(var(--dsh-content-font-size, 14px), calc(11px + var(--dsh-me-font-boost)));
  --dsh-me-fs-12: min(var(--dsh-content-font-size, 14px), calc(12px + var(--dsh-me-font-boost)));
  --dsh-me-fs-13: min(var(--dsh-content-font-size, 14px), calc(13px + var(--dsh-me-font-boost)));
  --dsh-me-fs-14: min(var(--dsh-content-font-size, 14px), calc(14px + var(--dsh-me-font-boost)));
}
```

**为什么必须带前缀**：这些变量定义在 `body` 上，落在全局命名空间；多个插件写同名属性时按 `<style>` 出现顺序后者赢，且所有消费方读同一个值——插件发布时间错峰时，升级一方会改掉另一方的界面。

- **小字号只有四档**（11/12/13/14），按**信息层级**选档，不照抄宿主某个控件的 px：**11** = 角标 / 计数 / 代码片段 / 标签胶囊；**12** = 辅助说明与元信息（描述、提示、状态行、工具名、分组标题、时间）；**13** = 正文与行标题；**14** = 输入框与按钮文字。原先 10px 的一律并入 11 或 12，不再出现 10px。
- 11–14px 文本一律 `font-size: var(--<前缀>-fs-N, Npx)`（N 取上面四档之一），不要写死。16px 及以上的标题/触屏输入用 `calc(16px + var(--<前缀>-font-boost, 0px))`（结构字号，不参与小字号收缩）。
- 固定 `line-height` 同步 `calc(Npx + var(--<前缀>-font-boost, 0px))`；正文已经用 `--dsh-content-font-delta` 的行高不要重复加。
- 下面的几何速查表记的是**宿主抄写值**（13/20、12/22、11/15），都是 14/15px 标准档的设计值；本仓库插件按四档归并，个别控件因此与宿主差 1px（如分组标题行宿主 11/15 → 插件 12/18）。以「同一层级同一档」为先，不为逐像素一致退回写死 px。
- ⚠️ **漏前缀不报错、不崩，只会静默回退到设计值（字号不缩放）**——这是共享变量方案唯一的陷阱，由每包 `tests/shared-vendored.test.mjs` 的四道门禁兜住（哈希、CSS 变量前缀、产物里的变量名、注入器更新已有 `<style>`）。
- `happy-dom` 不解析 `min()`（会把 `min(12px,14px)` 算成 16px）；只用它做结构断言的测试要显式把 `--<前缀>-fs-*` 覆盖成设计值（先例：`dsh-session-context-config/scripts/smoke.mjs`）。

### 2.1 触发器 chip —— 对应宿主的 `.workspace`（工作区）与 `.seat`（模式）

| 项 | 值 |
|---|---|
| 布局 | `inline-flex`，`align-items:center`，`gap:4px` |
| 尺寸 | `min-height:28px`，`padding:0 8px`，`max-width:min(100%,240px)`（工作区是 360px） |
| 圆角 / 边框 | `border-radius: var(--dsw-radius-sm)`，`border:none` |
| 默认态 | 透明底，`color: var(--dsw-alias-label-primary)`，13px / 20px，字重 500 |
| 悬停 / 展开 | `background: var(--dsw-alias-interactive-bg-hover)` |
| 图标 | 16px，`flex:none`，色 `label-primary` |
| 后缀箭头 | 16px，色 `label-caption` |
| 文字 | `min-width:0` + 省略号，保证窄容器里先压文字不压图标 |

出处：`ui-conversation/.../HeroShell.module.css` 的 `.workspace`；`ui-agent-preset/.../AgentPresetSeat.module.css` 的 `.seat`（两者几何一致，注释里也写明「mirrors HeroShell's .workspace」）。

**会话头部的「模式」标签小一档**（`AgentPresetLabel.module.css` 的 `.label`）：22px 高、12px / 22px、`label-tertiary`、`border-radius: var(--dsw-radius-xs)`、`gap:4px`、`padding: 0 2px 0 0`，图标 14px。它引用的 `background: var(--dsw-alias-fill-tsp-secondary)` **在整个 UI 源码里没有定义**，实际等于透明底——想和它对齐就照抄这条声明，不要自己补填充色。本项目对应 `.cp-seat[data-compact="1"]`。

### 2.2 下拉菜单 —— 对应宿主的 `Menu` / `MenuSurface` / `MenuItem`

| 项 | 值 |
|---|---|
| 卡片 | `padding:4px`，`border-radius: var(--dsw-radius-lg)`，`border:0`，`box-shadow: var(--dsw-elevation-prominent)`，底色 `--dsw-specific-menu` + `backdrop-filter: var(--dsw-menu-backdrop-filter)` |
| 宽度 | 下限 `min(144px, 100vw-24px)`，上限 `min(360px, 100vw-24px)`，`width:max-content` |
| 行 | `display:flex`，`gap:6px`，`width:100%`，`min-height:34px`，`padding:6px 8px`，`border-radius: var(--dsw-radius-md)`，13px / 20px |
| 行悬停 / 键盘焦点 | `background: var(--dsw-alias-interactive-bg-hover)`，焦点不画 outline |
| 行图标 / 勾 | 14px；勾在行尾，色 `label-primary` |
| 分组标题行 | `padding:6px 8px`，11px / 15px（宿主值；本项目按四档统一为 12px / 18px），色 `label-tertiary` |
| 分隔线 | 高 `.5px`，`margin:3px 8px`，色 `border-l2` |
| 多行条目 | 名称 13/20 `label-primary`，描述 12/16 `label-caption`，`white-space:normal` |
| 进场动画 | 只动 opacity，时长走 `--dsh-menu-*`；`prefers-reduced-motion` 归零 |

出处：`ui-primitives/src/Menu.module.css`、`MenuSurface.module.css`、`MenuRow.tsx`。

**需要筛选的下拉：基线上自己拼，别等宿主**。`ui-primitives` 没有 Select / Combobox；`Menu` 的 `search` 筛选属性从 DSH **0.2.3-alpha.1** 才有（0.2.2-rc.5 的 `Menu` 没有 `search`，也没有 `maxVisibleRows`；核对：`git show dsh-v0.2.2-rc.5:packages/client/ui-primitives/src/Menu.tsx`）。所以「可筛选下拉」在基线上要用基线里就有的零件组成，观感才与宿主菜单一致：

- 卡片壳用 `MenuSurface`（圆角 + `--dsw-menu-surface-fill` + `backdrop-filter` + macOS backing 都由它给），自己只补排版、层级与裁切：`padding:4px`、`display:flex` + `flex-direction:column`、`overflow:hidden`、`border:0`、`box-shadow: var(--dsw-elevation-prominent)` 与就地重绑的 `--dsw-elevation-stroke-color`（`z-index` 见下条）。
- 浮层 `createPortal` 到 `document.body`：宿主 `Modal` 的卡片是 `overflow: hidden`，对话框里的浮层留在原地会被裁掉；`react-dom` 在平台种子表里，可以直接 require。
- `z-index: 1100`（宿主菜单浮层同值；Modal 的 `.root` 是 1000）。
- 定位按 `getBoundingClientRect` 量触发器、再夹进视口写成 `position: fixed`；只算可用高度上限，**不量卡片自身**——卡片高度随筛选结果变化，量它会引出「量 → 提交 → 重渲染 → 再量」的循环（§3.2 的「先量后放 + 同值 bail」在这里只用于触发器坐标）。下方放不下就翻到上方、按底边定位。
- 外部点击用 `useDismissOnOutsidePointer(root, open, setOpen, portalRef)`；Escape 的 `preventDefault` 会让宿主 Modal 的 document 监听不接管，所以只收浮层。
- 行几何照抄 2.2 的表：34px 行高、`padding:6px 8px`、`radius-md`、13/20、悬停 `interactive-bg-hover`；选中用行尾 14px 勾，**未选中的行也留同宽空位**。

先例：`dsh-workspace-mods` 的 `src/client/ui/FilterSelect.tsx`（工作组配置对话框的目录下拉）+ 纯函数 `filter-select.ts`。

### 2.3 需要留意的排版细节

- 行内「名称 + 描述」两行时，行高从 34 起，靠 `align-items:flex-start` 让图标/勾与首行文字对齐（勾的 `margin-top` 约 3px）。
- 行尾有勾时会给剩余列挤位：**未选中的行也要留出等宽的空勾位**，否则数字/短标签会左右跳（本项目踩过，见 `client.js` 里 `MenuRow` 的占位 span）。
- 卡片内边距 4px 时，内嵌的状态块要用 `padding:4px 8px` 才能和行的左右边对齐。
- 清单类区域（工具状态那种可能上百条的列表）用**固定可视高度 + 内部滚动**，不要截断成「另外 N 个」：区域高度稳定，菜单不会再随数据长高。本项目对应 `.cp-tools`。

### 2.4 复选行与分段选择

复选行是本项目自绘（原生 checkbox）；分段选择直接用宿主 `SegmentedControl`（`ui-primitives`，第 0 节，选项表在 `src/client/panel/options.ts` 的 `GROUP_STATES` / `TOOL_STATES`），组 / server、工具行渲染的都是这个宿主组件；**档位行是自绘的配置页页签**（`src/client/panel/ProfileTabs.ts`，几何抄 `dsh-skill-mcp-command-manager` 的页签行，与第 8 节「页面页签行」同口径）——三个配置页（SCC / SMC / workspace-mods）的页签必须同一套观感，分段选择留给组 / server / 工具行。

- **复选行**：`<label>` 包住 `input[type=checkbox]` + 文字，点整行文字即可切换。勾选框 16×16、`accent-color: var(--dsw-alias-brand-primary)`、与文字 `gap: 8px`；DSH 原版 gap 是 6px，本项目 13px 字号用 8px。出处 `ui-primitives/src/Checkbox.tsx` + `Checkbox.module.css`。对应 `.cp-check` / `.cp-checkBody`。
- **分段选择（宿主组件的观感抄写值）**：轨道 `padding: 4px`、`border-radius: var(--dsw-radius-md)`、底色 `--dsw-alias-interactive-bg-hover`；选中片高 28px、底色 `--dsw-alias-bg-layer-1`、`box-shadow: var(--dsw-elevation-soft)`、圆角 `--dsw-radius-sm`；未选中文字 `label-secondary`，选中 `label-primary`。出处 `ui-primitives/src/SegmentedControl.tsx` + `SegmentedControl.module.css`。
- **选中态不是实心品牌色**：DSH 的分段选中片是「抬起的浅色面」，靠阴影和轨道底色分离；状态色调（开启/延迟/关闭）只染选中段文字，取 `state-success/warn/*` token。不要把选中段做成黑底白字。四态标签字面接近（组的「开启」与「默认」都是全开），差别靠每个选项的原生 `title` 说明，组头另放一个 `?` 标记承载总说明。
- 键盘行为：宿主 `SegmentedControl` 自带 tablist + roving tabindex（方向键走位、`aria-selected`），冒烟脚本断言的就是这套 DOM 契约；本项目不再自绘 radio 版本。

### 2.5 圆角与「全圆」的 superellipse 退出

`ui-theme/src/styles/corner-shape.css` 在 `@supports (corner-shape: superellipse(1.5))` 里给 `*`（含 `::before/::after`）设了 `corner-shape: superellipse(1.5)`。所以任何**不封顶**的圆角——`border-radius: 50%`、`999px`、或远大于盒子高度的 pill 半径——都必须在**同一条规则里**配 `corner-shape: round`，否则胶囊两端被切方、圆点变成超椭圆。宿主有全量 spec（`ui-theme/tests/corner-shape-styles.client.spec.ts`）只扫 `packages/`，插件不在覆盖内，只能自查。本插件对应 `.cp-msgBadge` / `.cp-tag`（999px）与 `.cp-sw`（50%）。

**实心状态色块上的文字不要写 `#fff`**：前景色随主题翻转，用 `--dsw-alias-bg-layer-3` 或 `--dsw-alias-label-primary-foreground`（宿主先例 `ui-agent-preset/.../AgentPresetSection.module.css`）。

### 2.6 样式注入规则

- 样式写在 `*.module.css` 里，构建期由 preset 的 lightningcss 插件编译进 bundle、factory 求值期注入带 `data-plugin-css` tag 的 `<style>`（skip-if-present 幂等；官方 preset 同款取舍：卸载后样式残留）。
- **禁止 inline style 对象**：hover / focus ring / 箭头旋转 / 折叠动画 inline 表达不了。
- 类名空间每插件专属前缀（`dsws-` 先例，`dsh-me-` 恒等——前提见 `plugin-build.md` 的 CSS Modules 条目）。
- 顺序敏感的多张表用显式有序清单钉注入顺序（`CSS_SHEET_ORDER`），新增文件必须登记。

### 2.7 对话框（`ui-primitives` 的 `Modal`）

宿主所有对话框都走它（重命名会话、停止并归档、风险确认）；`ui-primitives` 在平台种子表里，插件直接 import。四个座位由组件提供，**不要 `headless` 自绘**：

| 区段 | 几何 |
|---|---|
| 层 | overlay `fixed inset:0`、`padding: max(24px,var(--dsh-frame-overlay-top,24px)) 24px`；mask 底色 `--dsw-alias-bg-mask-1`、`backdrop-filter: var(--dsw-mask-blur)` |
| 卡片 | `width:min(380px,100%)`、`padding:0 0 24px`、`gap:20px`、`border-radius:var(--dsw-radius-panel)`、底色 `--dsw-alias-bg-layer-2`、阴影 `--dsw-elevation-prominent`、`overflow:hidden` |
| header（标题栏） | `padding:22px 24px 12px` → 高 58px；标题 16/24、字重 500、`label-primary`；关闭钮 28×28、`radius-sm`、`label-secondary`、图标 14、hover `interactive-bg-hover` |
| description 座位 | 14/22、`label-primary`、`padding:0 24px`（主说明句写这里，别在正文里自己排一段） |
| body 座位 | `padding:0 24px`；紧跟 header 时 `margin-top:8px`，有 description 时 `margin-top:20px` |
| footer 座位 | `display:flex; justify-content:flex-end; gap:8px; padding:0 24px`，卡片底部自带 24px |

正文（body 里的内容）约定：

- **不要再套一层带左右内边距的卡片**：24px 已是宿主缩进，里面再加 10/12px 会变成 34–36px，和宿主弹窗明显不一样（`dsh-workspace-mods` 的快速归档弹窗踩过）。只有需要滚动或分组时才用边框/底色，且左右不为装饰再加内边距（整块的滚动交给 `contentClassName`）。
- 说明句 14/22 `label-secondary`（`RiskConfirmation`）；列表 13/20 `label-primary`、`padding-left:18px`、`<li>` 允许换行（`ui-workspace` 的 `.archiveActivity`）；状态行 12/18 `label-secondary`；错误 12/18 错误色（重命名对话框的 `.renameError`）。
- **正文块间距**：块与块之间 12px（宿主在 8–16 之间取值：列表到其后的错误/状态 8、主体段之间 16，本仓库统一取 12）；字段内「标签 → 控件」6px（`settings-form`）；不要给单个块再加 `margin-top` 把间距叠成 20+。
- 输入框两种既有形态，按场景二选一、不要自造第三套：对话框内单行输入 44 高 / `padding:7px 14px` / `radius-lg` / 14px（重命名会话）；表单字段 34 高 / `padding:0 12px` / `radius-md` / 13px + 底色 `bg-layer-3`（`settings-form`）。简单控件优先直接用 `Input`（32 高 / 14-22 / `bg-layer-1` / `radius-md`），它的 `className` 落在包裹层上、只用来定宽。**数字输入用 `type="text"` + `inputMode="numeric"`**（宿主 `settings-form` 口径），不用 `type="number"`：后者会带出各平台的步进器、并让滚轮/本地化数字影响取值，合法性由调用方的解析规则自己判。
- 初始焦点用 `data-modal-autofocus`（组件据此保留返回焦点），**不要** React `autoFocus`。
- 按钮：footer 用默认尺寸（36 高、14/22、`0 14px`），成对「outline 取消 + primary 确认」；紧凑的行内快捷键用 `size="sm"`（28 高、12/18、`0 10px`、`radius-sm`）。危险动作把文字染 `state-error-primary`（宿主 `.deleteAction` 先例）。
- **加宽**：`className` 传双类名 `min(440px,100%)`（`RiskConfirmation` 先例）+ `max-height:100%` + `overflow:hidden`，滚动区交给 `contentClassName`；双类名是为了不依赖插件样式表与宿主样式表的注入先后。

出处：`ui-primitives/src/{Modal.tsx,Modal.module.css,RiskConfirmation.module.css,Button.module.css,Input.module.css,settings-form/fields.module.css}`、`ui-workspace/src/client/session-actions/{RenameSession.tsx,ArchiveSession.tsx}`。

## 3. 槽位接入

本节留注册时必须遵守的通用规则，以及与视觉落地直接相关的两条。完整挂载点清单与「换组件」先例是另一份速查（`slot-mount-points.md`），改到未列出的槽位时再查。

- **注册一律包 `ctx.slots.inject(slot, () => ctx.slots.register(...))`**：冷启动时声明方可能晚于插件激活，裸 `register` 抛错会让该 entry fiber failed（rc.2 非 required 条目只 warning，rc.1 会整体拒绝启动）。
- **keyed 槽必须带 `options.key`**（运行时检查）；**list 条目必须带 `id`**（不是 key）；single 槽不同优先级互相遮蔽、同优先级才 throw；卸载插件自动还原官方注册。
- **session 作用域注册项的 `inject` 首参是 sessionId**（`runInject` 把 binding.key 当实参）；标准 props 也会经 `BUILTIN_SOURCE` 送达 sessionId，两条通道并存。
- **`[data-slot="<key>"]` 是唯一稳定结构锚点**（外层 `display:contents`），CSS Module 类名带哈希、不可当契约。
- 宿主 `Slots.listSubTree` 有 input 校验 bug（无论传什么都报 `"input" must be an object`），查槽位结构直接读宿主源码（`packages/client/ui-renderer/src/client/scoped-slots.tsx`）。

### 3.1 新会话 hero 行的插件选项：不要自己选父层

宿主把插件选项包在 `.heroOptions`（`margin-left:auto`）里推到行尾。**不要用锚点反选这一层，也不要给整块定 order**：多个插件各改一次会互相踩，胜负还取决于样式注入顺序。摊平 `.heroOptions` 与模式选择器区号由 `dsh-remote-web-ui` 独占；跨界区号各条目在自己根元素上自声明（双类名，或根类跨槽共用时用「槽位 + 自有类」），槽位 `order` 只定同区内先后。分段表与硬规则见 `slot-mount-points.md` 的「hero 行 order 契约」。

### 3.2 浮层怎么放

宿主用 CSS anchor positioning（`position-anchor` + `anchor()` + `position-try-fallbacks`）。我们这套是手写实现的简化版：`portal` 到 `body` + `position:fixed`，**渲染后量自己的尺寸再定坐标**，右侧与底部都夹在视口内，下方放不下就翻到触发器上方。要重做定位时优先沿用「先量后放」，别退回「渲染前估算」。**「先量后放」必须带同值 bail**：`useLayoutEffect` 量完再 setState，新坐标与上一个 state 相等时返回上一个 state——否则每轮 set 新对象 → 重渲染 → 再测量，死循环。

### 3.3 会话头部右上角的常驻按钮

`conversation.session.header.utilities` 是唯一能贴右上角的 list 槽：ui-conversation 先渲染它、再渲染「...」菜单按钮（`ConversationSession.tsx`），所以条目落在「...」左侧。`conversation.session.header.corner` 在「...」右侧，是 single 槽且已被 `ui-sidebar-right` 占用，不要抢。常驻入口用 chip 而不是纯图标：28 高、`padding:0 8px`、`gap:6px`、radius-sm、13/20 字重 500、图标 16px、名字超宽省略号（几何同「工作区 / 模式」chip）；先例 `dsh-ui-mods` 的 header-open-in-app 功能（点击直启、悬停换应用）。

## 4. 本项目对宿主样式的复刻对照

数值都写在 `src/client/**/*.module.css`（构建期编译进 client bundle），本文只解释「抄的是谁、为什么这么写」。

| 本项目 | 复刻自 | 说明 |
|---|---|---|
| `.cp-seat` / `.cp-seatIcon` / `.cp-seatLabel` / `.cp-seatCount` / `.cp-seatChevron` | `.workspace` / `.seat` | 计数器是本项目加的，用 12px `label-caption` |
| `.cp-seat[data-compact="1"]` | `.label`（会话头部「模式」标签） | 22px 高、12/22、`label-tertiary`、图标 14px；仅会话头部使用 |
| `.cp-menu` | `MenuSurface` + `Menu.module.css` 的 `.list` | 材质、圆角、4px 内边距、阴影缝合变量 |
| `.cp-pop` / `.cp-popHead` | `MenuSurface`（同上） | 预览浮层：半径、材质、阴影与菜单一致（无描边、`--dsw-specific-menu` + backdrop、`--dsw-elevation-prominent`），只有位置由 JS 量算 |
| `.cp-menuHead` / `.cp-menuNote` | `.label`（分组标题） | 右侧说明是本项目加的 |
| 宿主 `SegmentedControl`（直接 import） | `SegmentedControl` | 组 / server、工具行的分段选择用宿主组件，tablist 语义随组件自带；档位行改用配置页页签（`.cp-profileTabs` / `.cp-profileTab`，几何见第 2.4 节） |
| `.cp-check` / `.cp-checkBody` | `Checkbox` | label 包 input，点文字即切换；标题 13/20 + 说明 12/18 |
| `.cp-groupHead` / `.cp-sep` / `.cp-sectionHead` / `.cp-sectionTitle` | 无直接对应 | 工具分组标题行、档位卡内分隔线、分区小标题（附加规则 / 工具目录） |
| `.cp-btn` | `ui-primitives` 的 Button | md 档：36px 高、14px 字、radius-md、`0 14px`；主按钮 `--dsw-alias-button-primary-fill` + 前景色（不是品牌色 + `#fff`） |
| `.cp-tool` / `.cp-nameCell` / `.cp-stateTag` / `.cp-tokenTag` / `.cp-clear` | 宿主 `Tag` | 工具清单的定宽列：名字（含两枚标签）/描述（超宽折行，完整显示）/状态。两枚标签都用 `Tag` 胶囊：`.cp-stateTag` 按生效状态取 `success` / `warning` / `neutral` 色调并补一圈同色 inset 描边（`.cp-stateTagInner`），被组或 server 改写时用 tooltip 说明本行选择；`.cp-tokenTag` 用默认 `outline` 灰标签显示 token 估算 |
| `.cp-row` / `.cp-rowMain` / `.cp-rowName` / `.cp-rowDesc` / `.cp-rowCount` / `.cp-rowCheck` | `.item` / `.itemIcon` / `.itemLabel` / `.check` | 两行条目 + 行尾计数 + 勾 |
| `.cp-menuSep` | `.separator` | 0.5px + `border-l2` |
| `.cp-status` / `.cp-statusRow` / `.cp-tools` | 无直接对应 | 会话头部的工具状态清单，沿用本项目自己的紧凑排版；`.cp-tools` 是固定可视高度 + 内部滚动的清单区（全量渲染，不截断成「另外 N 个」） |

## 5. 验证配方

```bash
node --check lib/client.js
node scripts/smoke.mjs        # happy-dom 里渲染配置面板与两个 chip 并点击，断言结构与语义
```

冒烟脚本覆盖不到像素，只断言结构与语义（seat 结构、`aria-checked`、勾只在选中行、配置面板的复选行/分段选择语义与 label 可点、头部菜单含状态块与确认块）。真相看截图：截 DSH 桌面窗口，对照 2.1/2.2/2.4/8 的几何自己比。**不要用系统级鼠标/键盘自动化去点 UI**（打断用户操作、留文字选中）。真渲染验证脚本（读 checkout 主题表 + 容器规则渲 HTML、无头截图量残差）先例在 `dsh-model-mods/scripts/preview-*.mjs`。token 查询通道：`cordis_inspect_query` 的 Client `Theme.listTokens` 可用；`Slots.listSubTree` 有 input 校验 bug（无论传什么都报 `"input" must be an object`），查槽位结构直接读宿主源码。

查宿主源码时最省事的几条命令（`DSH_SRC` 换成你的源码路径）：

```bash
rg -n "heroOptions" packages/client/ui-conversation/src
rg -n "data-slot=" packages/client/ui-renderer/src/client/scoped-slots.tsx
rg -n "^\.item|^\.label|^\.separator" packages/client/ui-primitives/src/Menu.module.css
rg -n "menu-surface-fill|radius-sm" packages/client/ui-theme/src/styles
```

## 6. 源码地图

| 路径（相对 DSH 源码根） | 看什么 |
|---|---|
| `packages/client/ui-conversation/src/client/skeleton/ConversationContent.tsx` | hero 行的 JSX、四个槽位的调用与 props |
| `packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css` | `.heroWorkspaceRow` / `.heroOptions` 的 flex 与外边距 |
| `packages/client/ui-conversation/src/client/skeleton/HeroShell.module.css` | 工作区 chip 的几何 |
| `packages/client/ui-conversation/src/client/skeleton/ContextMeter.tsx` | 「点按钮开浮层」的完整宿主范例：portal + 外部点击关闭 + Escape |
| `packages/client/ui-agent-preset/src/client/AgentPresetSeat.tsx` + `.module.css` | 模式 chip 与 `Menu` 的用法、菜单项两行文案 |
| `packages/client/ui-primitives/src/Menu.module.css` / `MenuSurface.module.css` / `MenuRow.tsx` | 菜单卡片、行、勾、标题行、分隔线的全部几何 |
| `packages/client/ui-primitives/src/Checkbox.tsx` / `Checkbox.module.css` | 复选行：16px 原生勾选框、`accent-color`、label 包 input |
| `packages/client/ui-primitives/src/SegmentedControl.tsx` / `SegmentedControl.module.css` | 分段选择：轨道、28px 段、抬起选中片、键盘 walk |
| `packages/client/ui-theme/src/styles/base.css` | 圆角与字体栈 |
| `packages/client/ui-theme/src/styles/design-platform.css` | 颜色 token、菜单填充（浅 70% / 深 64%） |
| `packages/client/ui-theme/src/styles/gradient-shadow-text.css` | elevation 三档与 `backdrop-filter` |
| `packages/client/ui-theme/src/styles/focus.css` | focus ring 宽度与颜色约定 |
| `packages/client/ui-theme/src/styles/corner-shape.css` | superellipse 圆角；全圆形状要 `corner-shape: round` 退出 |
| `packages/client/ui-theme/src/client/styles.ts` | 上述各表由谁、何时上屏 |
| `packages/client/ui-renderer/src/client/scoped-slots.tsx` | `SlotOutlet`、`[data-slot]` 锚点、`display:contents`、list/single/chain 的分发 |
| `packages/client/modules/src/client/system.ts`、`manifest.ts` | `dsh.client.external` 怎么解析——为什么 `require` 只有基线模块 |

⚠️ **桌面安装里的源码在 `app.asar` 内**：普通 shell、ripgrep、node 都读不进去（只有宿主自己的文件读取能打开）。查样式一律用上面的源码仓库；实在要读 asar，按 asar 头解析（`extract.mjs` 这类小脚本），不要指望 `cat` / `rg`。

### 6.1 跨插件机制（非 UI）

| 路径（相对 DSH 源码根） | 看什么 |
|---|---|
| `packages/core/agent/src/index.ts` | `CreateAgentOptions.setup` 契约（setup 里注册的预设插件/监听器先于 `agent/created`）与 create/announce/dispose 生命周期 |
| `packages/core/agent-loop/src/runtime-context.ts` | system prompt 与 runtime-context 快照的投影/去重：system 节点 0、快照 append/replace 条件 |
| `packages/context/time-context/src/index.ts` + `request-zone.ts` | 时间采样的 pre-step（`prepend`）、三行文本（时间/浏览器时区/间隔）、`refreshIntervalMs` |
| `packages/context/agent-instructions/src/index.ts` | 工作区指令的 pre-step（默认 push）、增量/去重/投影 |
| `vendor/cordis/src/events.ts` | 事件顺序：`prepend` = unshift、waterfall 外层先跑；「同类监听器谁包住谁」的判据 |
| `docs/user/guide/providers.md` | pi-ai reasoning effort 行为权威文档 |

## 7. 明确不可复用的东西

| 东西 | 为什么不行 |
|---|---|
| CSS Module 哈希类名（`.an3WzG_heroOptions`） | 每次构建都变 |
| `clsx` 等宿主包自己的依赖、包内子路径 specifier | 不在 `PLATFORM_MODULES` 种子表（`platform.ts`，核对为 11 项）；`ui-primitives` 本体**在表内**，`require` 直接可用 |
| `ui-conversation` 等宿主 UI 包的内部 React 组件（HeroShell 等） | 包有 `dsh.client` 声明、可作 graph row require，但 `./client` 导出面是 cordis 插件与服务契约（`apply`/`inject`/`ConversationController` 等），不导出内部组件；内部路径不属于公开契约 |
| 宿主的 anchor-positioning 定位代码 | 依赖较新的 Chromium 特性与宿主自己的 `position-try` 变量；我们用的是 JS 量尺寸方案 |

## 8. 配置页版式（全页配置页共用；插件页内嵌表单另见本节末段）

适用对象：本仓库的三个**全页配置页**——`dsh-session-context-config`（上下文档位）、`dsh-skill-mcp-command-manager`（Skill · Command · MCP）与 `dsh-workspace-mods`（工作台配置）。三者都是 `sidebar.panellist` 入口 + `main` keyed 页面（`main` 的 `inject` face 带 `presentation: 'panel'`；`closePanel` 是可选传参，调 `layout.selectPanel(null)` 回会话；workspace-mods 在没有 `layout` 服务时不传它，页头因此不渲染关闭钮），版式必须一致；改一侧先看另外两侧。以下通用几何以 SCC / SMC 为基准；`dsh-workspace-mods`（「工作台配置」）沿用同一套页头 / 页签 / 卡片 / 页脚骨架，差异与补充见本节「workspace-mods 先例」一段。插件页里的内嵌详情表单 / 行配置表单（`plugins.bundle.config` / `plugins.row.config`）是另一类先例，见本节末段。

**骨架**（自上而下）：

| 区段 | 几何 / 规则 |
|---|---|
| 页头 | 34×34 图标（radius-sm、`bg-layer-2`）+ 标题 16/24 600 + 说明 12/18 `label-secondary`；内距 `14px 22px 12px`，合计约 70px，**底部分隔线归页头**；关闭钮 30×30 radius-sm 贴右。**页面页签不进这里** |
| 页面页签行 | 页头**分隔线之下**的正文首行（body 的第一个子元素），不占页头高度、行底不再画线。几何抄宿主 `SegmentedTabs` 的 `sm` 档：轨道 padding 2px、radius `md+2`、底色 `bg-module-platform`；tab 30px 高、`0 16px`、13/20、未选 500/`label-secondary`；选中片 `bg-layer-3` + 0.5px `border-l3`、600。SCC 的档位页签复用这套几何（自绘 `ProfileTabs`），整行吸顶：遮挡挂在页签轨道上（一圈页面底色柔光 `box-shadow: 0 0 10px 10px`），行自身透明，吸顶时只留页签（新建/左移/右移/删除收起）。workspace-mods 的页签（侧栏显示 / 会话与消息 / Git 工作树 / 子代理 / 工作组）同样用这套几何，但页签行固定、不参与滚动吸顶；未保存页签在标签右侧画 6px 品牌色圆点（配 `corner-shape: round`），`title` 提示「有未保存的改动」 |
| 正文 | 卡片承载：0.5px `border-l4` + `bg-layer-1` + `radius-lg` + `14px 16px` 内距 |
| 卡片头 | 标题行 + 可选描述行，**各占一行**：标题 13/20 600，描述 12/18 `label-tertiary`（**允许换行**，不 nowrap）；统计/徽标紧跟标题同一行。无描述时标题上下居中（头上下 padding 相等）。头与正文之间画 `0.5px` `border-l4` 分割线。**卡片本体不设内距**（`padding:0`），上下留白分别由头（`12px 16px`）和正文容器（SCC / SMC 为 `8px 16px 14px`，workspace-mods 为 `10px 16px 14px`）自己控制——不要给卡片再叠一层 padding，否则头/正文各多一段留白 |
| 折叠卡 | 头与普通卡片头同构（标题行 + 可选描述），折叠时只显示头、**不画分割线**；展开时头与 content 之间画 `0.5px` `border-l4`。头内距 `12px 16px`，content `10px 16px 14px`。SCC 的消息/配置卡与工具组卡全部可折叠：标题行首一枚折叠箭头按钮（`▸`，展开后转 90°）负责键盘与读屏，**整块卡头是鼠标热区**（点标题、说明、留白都收展）；卡头里的附加控件（工具组的组状态分段与问号提示）用 `stopPropagation` 与热区隔离，不嵌套可点区域——**ConfigCard 的卡头不放开关**，卡级开关一律在正文首行（见本节「卡级开关放正文首行」）；工具组卡是另一种卡（头是「组名 + 计数 + 组状态」的复合行，折叠后仍要能切状态），不属本条；折叠态按卡片标题 / 组 id 存 localStorage（纯显示偏好，不进档位）。正文折叠用 `hidden` 而不是卸载——卡里有输入框（人设文本、手动 kind），卸载会丢半截输入 |
| 页脚 | 数据文件/状态说明，或全局操作 + 状态提示；固定页底，不随正文滚动（workspace-mods：「重新读取」按钮在左 + 全局状态行占满右侧，0.5px `border-l4` 上分隔线 + `bg-layer-1`） |

**加载与错误态**：页头是页面骨架的一部分，数据没到也要先显示——加载提示放正文首行，错误态同样保留页头、正文挂错误卡与重试，**不把整页替换成一行提示**（用户口径：loading 不得阻止 head 展示）。加载提示要写明在等什么；SCC 现状是品牌色脉冲点 + 13/20 标题 + 12/18 `label-tertiary` 说明，下面用与真实卡片同节奏的骨架卡占位（骨架条用 `bg-skeleton`，`prefers-reduced-motion` 下停用动画），SMC 现状是正文 `.loading` 文本行。两页都不给加载态加遮罩——页头始终可读可操作。

**页面级左右边距统一 22px**（用户纠正：页签行 22px 比两栏的 8/16px 大）：页头、页签行、正文、页脚一律 22px；两栏页里左右列**只在靠页边的一侧**承担这 22px，靠分隔线的一侧保留较小的列内距（SMC：`.rail` `10px 8px 12px 22px`、`.pane` `12px 22px 16px 16px`）。单栏页的滚动容器把 22px 写进自身 padding（SCC `.scroll` `16px 22px 26px`）。**同一面板里两栏与单栏混用时，单栏容器必须与两栏右列同值**（SMC 四个页签共用一条 `.pane, .paneScroll` 声明：`12px 22px 16px`，只有两栏右列额外把左边距降到 16px）——上下留白两套数字并存时，切页签卡片会上下跳。两栏各自滚动，右列的滚动条（宿主 `--dsh-scrollbar-width`，5px）额外占内容盒宽度——量到的卡片右缘会比 22px 多一个滚动条宽度，这是滚动容器的固有偏差，不要用负 padding 硬凑。行内字段说明（`.configDesc` 这类标签下的描述）不设 `max-width` 上限，跟随容器宽度换行。

**页签位置**：参照宿主 `ui-plugin-manager` 的 pageBar——tabs 在 `pageHead` 下方（`pageTabs` 是 `order:3; flex-basis:100%` 的第二行），**但本仓库口径更进一步：页头带底部分隔线，页签行放在分隔线之下、正文容器里**（workspace-mods 把它固定在滚动区之外），不和标题同块（用户纠正：页签被放进标题区 = 返工）。宿主值见 `PluginManagerPage.module.css` 的 `.pageTabs` / `.pageTabList`（`size="sm"`、`width:fit-content; min-width:240px`）。

**两栏页**：左列是固定宽度导航（220–260px：工作区/档位），右列是卡片流；两栏各自滚动，`.split` 用 `flex:1; min-height:0` 撑满页头到页脚之间。**不要给内容区套 `vh` 相对高度**（`height:min(560px,100vh-320px)` 这类写法会让清单被卡住，是返工项）。

**选中项**：只加一层 `interactive-bg-active` 底色（与侧栏「全局面板」列表选中项同款），**不加左侧色条、不加粗**；hover 用 `interactive-bg-hover`，键盘焦点才画 focus ring。

**列表卡头与筛选**：计数紧跟标题（不要 `margin-left:auto` 推到行尾）；标题下放占满卡宽的筛选输入框，匹配规则是**名称命中优先、描述命中其次**，过滤中计数显示「匹配 N / 总数」。

**布尔开关**：统一 `role="switch"` + `aria-checked`（不用 checkbox）。几何抄宿主 `Switch`：36×20 轨道（padding 2px）+ 16×16 圆点，选中 `brand-primary`、未选 `border-l3`，全圆轨道配 `corner-shape: round`。**所有行内开关（条目行、MCP 服务行、工具行）一律放行首（左）**，与「点行展开详情」拆成两个按钮（交互元素不嵌套），开关 `margin-top` 对齐首行文字。这条被用户连续纠正两次，按硬规则执行。

**卡级开关放正文首行**：作用于**整张卡**的轨道开关（`role="switch"`；现役两处：「系统提示词」的「显示自动注入的条目」与「其他注入消息（自动发现）」的「新发现的类型默认拦截」）**不放卡头**，而是卡头之下的正文首行——一行轨道开关（标题 + 紧跟的状态短文案 + 换行说明，共用 `PolicyRow` / `.cardPolicy`），与下方内容之间画一条 `0.5px` `border-l4` 分割线，且**分割线上下留白必须相等**（`padding-bottom` 与 `margin-bottom` 同值，当前各 2px；第一版上 8px、下 2px，被用户判为「上下 margin 不一致」）。理由：卡头与折叠热区同一行，塞得下开关、塞不下「开启后会发生什么」，而卡级开关必须带说明——`ConfigCard` 已删掉 `headExtra`，卡头只留标题、说明、统计与徽标。**分段选择（工具组的组状态、行内 server / tool）不适用本条**：它们不是开关，工具组卡的组状态还必须在折叠后仍可切换，所以留在卡头控件区 / 行内原位（见「布尔开关」一条）。同一页面里带开关的卡只有这一种样式（显示偏好与拦截策略共用），不要再发明第二种（用户口径：卡头开关与正文首行开关并存时，选正文首行，并把另一处一并统一）。

**行内信息顺序**：状态与提示（transport / 来源 / 连接状态 / 待重启这类标签，以及卡片头的统计与说明）**紧跟标题左对齐**，禁止 `margin-left:auto` 推到行尾；行内从左往右读，右端留白。同样被纠正两次。

**页级提示**：环境说明这类提示用**无底提示行**——告警色「提示」文字标签 + 说明文字，不套灰底/黄底卡片、不画边框，「提示」标签也不做胶囊底；它不该和卡片流抢层级。

**行内改名**：内容右侧一个 22×22 图标按钮（✎），点开内容变输入框，输入框右侧出现「保存 / 取消」两个**文本**按钮（ui-primitives 没有通用勾/叉图标，不要用 √ / ×）；回车保存、Esc 取消，失败保留输入框并由页头报错。图标按钮与输入框按行居中（`align-self: center`，不要 `margin-top` 硬顶）。内容不截断（不设 `max-width` + 省略号）。

**查阅型说明**（格式表、字段表）：做成**整行卡片、默认折叠、点标题展开**，放在页面页签行下方、两栏之上（横跨导航列与内容列），不属于任何一栏；展开后多栏排布、卡内滚动（`min(40vh,380px)`），不吃掉列表高度。

**workspace-mods（工作台配置）先例**：入口 `sidebar.panellist` 的 `id` 为 `workspace-mods`、`order` 50、`label` 返回「工作台配置」、组件是自绘 SVG 图标（`ConfigSidebarGlyph`，接 `{ size, active }`，选中态右上协作节点填实）；`main` 的 `key` 同 id，`inject` face 返回 `{ presentation: 'panel', closePanel }`，**无 `layout` 服务时省略 `closePanel`**（页头因此不渲染关闭钮）。页面根带 `data-config-page="workspace-mods"`，骨架自上而下是页头（34×34 图标内放 18px 图标、标题「工作台配置」16/24 600、说明 12/18）、固定页签行（`12px 22px 10px` 内距，轨道几何同「页面页签行」）、可滚动卡片流（`12px 22px 26px` 内距、卡间距 14px）与固定页脚。带草稿的页签（侧栏显示 / 会话与消息 / Git 工作树 / 子代理）各自持有草稿、脏判定、保存 / 还原按钮与状态行，工作组页签无草稿、只放打开工作组管理对话框的入口；面板全部挂载、用 `hidden` 切换，切页签不丢草稿。卡片沿用 0.5px `border-l4` + `bg-layer-1` + `radius-lg`、卡头 `12px 16px`（标题 13/20 600、描述 12/18 `label-tertiary`、0.5px 底部分隔线）、正文 `10px 16px 14px`（字段间距 12px）；字段标签 13/20 `label-secondary`，提示 / 不可用原因 / 状态行 12/18，数字输入用 `type="text"` + `inputMode="numeric"`，子代理条目是卡片内的 `bg-layer-2` 小卡（`radius-md`、12px 内距）。

**页签动作行与状态行（workspace-mods）**：动作行在卡片流之后左对齐——`保存`（primary、`size="sm"`，保存中显示「保存中…」）+ `还原`（outline、`size="sm"`）+ 状态行；状态行 12/18 `label-secondary`，错误改 `state-error-primary` 且 `role="alert"`，无消息时按脏/净显示「有未保存的改动」/「已保存」。按钮禁用规则：**无改动或保存中时保存与还原都禁用**；保存中只禁用当前页签的按钮、其余页签互不阻塞。**保存只提交当前页签的动作**（`display` / `messaging` / `worktree-config` / `subagents`），非法输入先在校验阶段拦下、不发请求；失败保留草稿并把 Host 原文写进本页签状态行，成功用返回快照更新基线（已保存页签回宿主值、保存期间的新编辑保留、其余页签按干净/脏各自跟随或保留）。页脚左侧「重新读取」是 outline `size="sm"`，重新拉快照并丢弃全部未保存草稿（失败保留草稿、页脚状态行报错），`reloading` 或任一页签保存中时禁用；右侧常驻全局提示说明「草稿互相独立、保存只提交当前页签、重新读取丢弃全部草稿」，操作结果（info / ok / error）也显示在这里。加载 / 错误态同样保留页头与页签：正文首行给加载文字，错误态是「读取配置失败」卡 + 重试按钮。

**实测基线**（窗口 2238×1004、DPR 1；仅 SCC / SMC 两个页面实测）：SCC 与 SMC 页头都是 70px 内容 + 1px 底部分隔线；SMC 正文 `.split` 高 810px（页头到页脚之间全部用上）；宿主 `role=switch` 关掉技能后，下一轮 catalog 里该技能消失（真机证据）。

**插件详情页配置表单（另一类先例）**：挂 `plugins.bundle.config` / `plugins.row.config` 的内嵌详情表单与行配置表单，和上面的全页配置页是两类形态——前者只服务「插件」页里的组合包详情页与行页，后者是 `sidebar.panellist` + `main` 的独立全页面。表单统一「保存 + 还原」两个按钮。字段先改本地草稿，点保存才写回并生效；无改动时两个按钮都禁用，保存中或不可写时保存也禁用，保存中还原也禁用；保存失败保留草稿并显示 Host 原文，保存成功后草稿回到宿主快照。内嵌在组合包详情页的配置块外层用卡片包裹（0.5px `border-l4` + `bg-layer-2` + `radius-md` + 16px 内距），按钮在卡片内左对齐（保存在前、还原在后）；行配置页沿用宿主页面、不另加卡片。先例：`dsh-ui-mods`、`dsh-web-extract`。**不采用官方 `SettingsForm` / `SettingsValueField`**：前者只有保存、没有整表还原，后者按逐字段清覆盖；本仓库配置表单保持自己的卡片 + 两个按钮。

## 9. 布局与交互实现细节

**焦点时机**：宿主的弹层定位已改为 CSS anchor-positioning（`position-anchor` + `position-try-fallbacks`），列表渲染由 `positioned` 门控（`portal` 时等锚点就绪；`Menu.tsx` 的 `positioned`），`autoFocus` 只在 `open && positioned` 时生效——焦点等到列表真正挂上才给，且**每次 open 只给一次**（滚动列表重新定位时不抢用户正在点的行）。

**折叠区的两个根因**（缺一个漏一条空白带）：① grid `0fr` 只压轨道项高度、不裁其自身 padding——轨道项必须是无 padding 的 clip 层，内容放内层 body；② 折叠容器若同时挂有带 gap 的基类，必须显式 `gap: 0` 覆盖。

**border-box**：宿主应用没有全局 border-box reset——尺寸约束落在内容盒上（弹窗 `max-height` 是内容盒，总高 = 值 + padding）；要按边框盒算得自己写 `box-sizing`。
