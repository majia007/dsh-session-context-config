/**
 * Client bundle 冒烟：把 lib/client.js 装进 `window.__ModuleLoader__` 桩，
 * 用假的 /session-context-config/api 数据在 happy-dom 里渲染配置面板与两个 chip，
 * 并模拟点击。
 *
 * 只断言结构与语义（seat 结构、aria-checked、勾只在选中行、宿主 SegmentedControl
 * 的 tablist 语义、复选行的原生语义、头部菜单含状态块与确认块），不做像素比对——
 * 外观核对看真实窗口截图。
 *
 * 依赖来自本项目 devDependencies（react/react-dom/happy-dom）；跑之前先 pnpm build。
 * 断言与旧版逐字一致，仅三处随结构迁移：bundle 路径 client.js → lib/client.js、
 * 依赖从 DSH_SRC 的 pnpm store 借改为本地 node_modules、mount 时把注册面的
 * inject face 合并进 props（组件不再收 ctx，sessionId 由 face 提供）。
 */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const bundle = resolve(here, '..', 'lib', 'client.js')

const require = createRequire(import.meta.url)

// 先把 happy-dom 的 window/document 装成全局,再 require react-dom:React 在模块初始化时
// 用 canUseDOM 决定 input 事件走原生还是 IE9 polyfill。若此时还没有 document,受控输入框的
// input 事件不会触发 onChange,冒烟里模拟输入会静默不生效(看起来像「组件没响应输入」)。
const { Window } = await import('happy-dom')
const win = new Window({ url: 'http://localhost/', width: 1280, height: 800 })
for (const key of [
  'window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'SVGElement', 'Text',
  'Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'getComputedStyle',
  'requestAnimationFrame', 'cancelAnimationFrame', 'ResizeObserver', 'localStorage',
]) {
  const value = key === 'window' ? win : key === 'document' ? win.document : win[key]
  try {
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  } catch {
    /* navigator 在 Node 里是只读访问器，跳过即可 */
  }
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true

const React = require('react')
const ReactDOM = require('react-dom')
const ReactDOMClient = require('react-dom/client')
const ReactDOMTestUtils = require('react-dom/test-utils')
const act = React.act ?? ReactDOMTestUtils.act

// happy-dom 不解析 min();把共享字号变量钉在 14px 标准档的设计值上,
// 让 12/13px 的 computed 断言仍然可读。变量名带本包前缀(cp),与生成文件 tokens.module.css 一致。
for (const px of [11, 12, 13, 14]) {
  win.document.body.style.setProperty(`--cp-fs-${px}`, `${px}px`)
}

/* ── 假数据：两个档位、十五个工具（超过可视行数，验证不截断）、一个空白会话 ── */

const tools = [
  {
    name: 'read',
    description: 'Read a file',
    group: 'files',
    server: null,
    chars: 100,
    tokens: 80,
    // 初始占用由 Host 目录直接给（`deferTokens`）:面板不按总占用重算。
    deferTokens: 30,
    source: { kind: 'plugin', label: '文件工具', detail: '插件：@deepseek-ai/dsh-tool-fs\n判定：DSH 官方工具目录', evidence: 'catalog' },
  },
  { name: 'write', description: 'Create or fully replace a UTF-8 text file.', group: 'files', server: null, chars: 120, tokens: 90 },
  ...Array.from({ length: 13 }, (_, index) => ({
    name: `tool_${String(index + 1).padStart(2, '0')}`,
    description: `Generated tool ${index + 1}`,
    group: 'files',
    server: null,
    chars: 80,
    tokens: 40,
  })),
  // MCP 组按 server 分块渲染;跨 server 的共享资源工具 server 为 null,
  // 必须落在组头下的「资源访问」区,否则一块都渲染不到。
  { name: 'list_mcp_resource_templates', description: 'List parameterized resource URI templates from an MCP server.', group: 'mcp', server: null, chars: 60, tokens: 30 },
  { name: 'list_mcp_resources', description: '列出 MCP 服务器中可用的资源。', group: 'mcp', server: null, chars: 15, tokens: 10 },
  { name: 'mcp__docs__search', description: 'Search the docs server.', group: 'mcp', server: 'docs', chars: 90, tokens: 45 },
  { name: 'read_mcp_resource', description: 'Read an MCP resource by URI from the named server.', group: 'mcp', server: null, chars: 70, tokens: 35 },
]
const personaSlot = () => ({ enabled: true, override: false, text: '' })
const baselineFlags = (on = true) => ({ contract: on, requestDiscipline: on, toolOutputDiscipline: on, contextBudget: on, cardReceipt: on, untrustedFiles: on, custom: false, customText: '' })
const profile = (id, name, description, baseline = baselineFlags()) => ({
  // plan:policy 现在是配套段(绑 exit_plan_mode):fake 工具表里没有 exit_plan_mode,
  // 本行应渲染成只读配套行且标「当前未出现」;sections 里残留的 false 键应被忽略。
  id, name, description, groups: {}, servers: {}, tools: {}, contexts: {}, sections: { 'plan:policy': false }, channels: {},
  baseline,
  prompt: { prefix: personaSlot(), suffix: personaSlot() }, summaries: {},
})
// 已记录的 kind(新类型决策写进 channels):当前没观察到也要列出来、能改回去。
const recordedProfile = {
  ...profile('standard', '完整', '标准档位，处理代码和资料'),
  channels: { 'goal-round-driver': 'on' },
}
const snapshot = {
  ok: true,
  version: 4,
  profiles: [recordedProfile, profile('lean', '精简', '只留必要工具', baselineFlags(false))],
  // 新建档位下拉的模板来源:Host 快照里的当前插件内置预设,与已安装 profiles 分线。
  defaults: [profile('lite', 'Lite', '模拟 Lite', baselineFlags(false)), profile('zen', 'Zen', '模拟 Zen', baselineFlags(false))],
  lastUsedId: 'standard',
  sessions: { s1: 'standard' },
  baseline: { contract: true, requestDiscipline: true, toolOutputDiscipline: true, contextBudget: true, cardReceipt: true, untrustedFiles: true, custom: false, customText: '' },
  presets: [{ id: 'standard', name: '标准模式', tools }],
  defaultPreset: 'standard',
  tools,
  groups: [{ id: 'files', title: '文件' }, { id: 'mcp', title: 'MCP' }],
  sections: [
    // 按真实装配顺序排列(identity -1000 → 人设 → 宿主段 → 工具引导 → 收尾段);
    // 空文本段不进目录(与 /api/state 的过滤一致)。text 是面板 title 的来源。
    { name: 'harness:identity', chars: 48, text: 'You are an AI agent powered by DeepSeek Harness.' },
    { name: 'deployment:persona-prefix', chars: 20, text: '部署人设前缀' },
    { name: 'context:file-reference', chars: 300, text: '文件引用规则正文' },
    { name: 'tool:read', chars: 150, text: 'read 工具引导正文' },
    { name: 'tool:write', chars: 100, text: 'write 工具引导正文' },
    { name: 'tool:subagent', chars: 400, text: 'subagent 工具引导正文' },
    // MCP 服务器指令段:强绑定对应 server 的启用状态,面板列成只读行、不单独配置。
    { name: 'mcp:zcode-media', chars: 82, text: 'MCP 服务器指令正文' },
    { name: 'ui:deliverable-file-references', chars: 900, text: '文件展示与链接规则正文' },
    { name: 'harness:source', chars: 240, text: 'DSH 源码 checkout 说明正文' },
    { name: 'app:web-surface', chars: 900, text: 'Web GUI 说明正文' },
    { name: 'deployment:persona-suffix', chars: 20, text: '部署人设后缀' },
  ],
  contexts: [
    { name: 'working-directory:current', chars: 40, text: 'Current working directory: "D:\\\\work".' },
    { name: 'sandbox:policy', chars: 80, text: 'Sandbox policy: danger-full-access' },
    { name: 'approval:policy', chars: 40, text: 'Approval policy: never' },
    { name: 'subagent:identity', chars: 60, text: 'You are the root agent. Your name is "lead".' },
    { name: 'tool:subagent:depth', chars: 0, text: '' },
    { name: 'tool:subagent_fork:depth', chars: 0, text: '' },
    { name: 'session-context-config:environment', chars: 120, text: 'Environment: platform win32' },
    { name: 'harness:source', chars: 90, text: 'Current DeepSeek Harness implementation checkout: "D:\\\\src".' },
    { name: 'app:web-surface', chars: 60, text: 'Current DeepSeek Harness Web GUI URL: "http://127.0.0.1:26730".' },
    { name: 'third-party:probe', chars: 30, text: '第三方插件上下文正文' },
  ],
  channelsByProfile: {
    standard: {
      workspaceInstructions: { text: '<system-reminder>\n工作区指令正文\n</system-reminder>', chars: 40 },
      timeContext: { text: 'Time sampled while preparing turn 1, step 1: 2026-11-12T19:00:00+08:00', chars: 60 },
    },
  },
  observedChannelsByProfile: {
    standard: [
      { kind: 'agent-instructions', count: 1, chars: 40, text: '<system-reminder>\n工作区指令正文\n</system-reminder>' },
      { kind: 'time-context', count: 1, chars: 60, text: 'Time sampled while preparing turn 1, step 1: 2026-11-12T19:00:00+08:00' },
      { kind: 'skill-catalog', count: 2, chars: 80, text: '- demo: 示例技能' },
      { kind: 'plan/mode', count: 1, chars: 30, text: '计划模式提示正文' },
    ],
  },
  live: [{ sessionId: 's1', preset: 'standard', blank: true, profileId: 'standard', deferred: 1, hidden: 0, loaded: 0 }],
  diagnostics: [],
}
const SLOT_SESSION_ID = 's1'
let sessionState = {
  sessionId: SLOT_SESSION_ID,
  ok: true,
  blank: true,
  tools: tools.map((tool, index) => ({
    name: tool.name,
    state: index % 5 === 4 ? 'off' : index % 3 === 2 ? 'defer' : 'on',
    loaded: false,
  })),
}

const fetches = []
const translateCalls = []
let holdFirstTranslate = true
let pendingTranslate = null
// 模拟某条未知工具首次翻译失败、重试成功:覆盖面板把 Host 失败原因整行写出来与重试清错的路径。
let failFirstTool01 = true
// 首个 /api/state 先挂起:加载态用例要看到「快照未到」的那一帧(它先于其它组件挂载)。
let holdFirstState = true
let releaseState = null
globalThis.fetch = async (url, options) => {
  const target = String(url)
  fetches.push(target)
  if (target.includes('/api/translate')) {
    const text = JSON.parse(String(options?.body ?? '{}')).text
    translateCalls.push(text)
    if (holdFirstTranslate) {
      holdFirstTranslate = false
      return new Promise((resolve) => {
        pendingTranslate = (zh) => resolve({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, zh }) })
      })
    }
    if (failFirstTool01 && text === 'Generated tool 1') {
      failFirstTool01 = false
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: false, error: '未配置默认模型，无法自动翻译' }) }
    }
    return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, zh: `译：${text.slice(0, 24)}` }) }
  }
  if (holdFirstState && target.endsWith('/api/state')) {
    holdFirstState = false
    return new Promise((resolve) => {
      releaseState = () => resolve({ ok: true, status: 200, text: async () => JSON.stringify(snapshot) })
    })
  }
  if (target.includes('/api/session') && sessionState === null) {
    return { ok: false, status: 500, text: async () => JSON.stringify({ ok: false, error: '读取异常' }) }
  }
  const body = target.includes('/api/session') ? sessionState : snapshot
  return { ok: true, status: 200, text: async () => JSON.stringify(body) }
}
win.fetch = globalThis.fetch

/* ── 装载 bundle 并拿到注册的渲染函数 ─────────────────────── */

let factory = null
win.__ModuleLoader__ = { load: (registration) => { factory = registration.factory } }
new Function('window', 'document', 'fetch', readFileSync(bundle, 'utf8'))(win, win.document, globalThis.fetch)

/* ui-primitives 桩:镜像宿主 SegmentedControl 的 DOM 契约(tablist + tab 按钮 +
   aria-selected/roving tabindex/option.title 透传,见 ui-primitives/src/SegmentedControl.tsx)
   与 Tag 的 data-tone 契约(胶囊视觉由宿主 CSS 提供,冒烟只断言语义);几何与键盘走位
   不在冒烟范围,点选路径已覆盖。 */
const SegmentedControlStub = ({ id, value, options, onChange, label }) =>
  React.createElement(
    'div',
    { role: 'tablist', 'aria-label': label },
    options.map((option) =>
      React.createElement(
        'button',
        {
          key: option.value,
          id: `${id}-${option.value}`,
          type: 'button',
          role: 'tab',
          'aria-selected': option.value === value,
          tabIndex: option.value === value ? 0 : -1,
          title: option.title,
          onClick: () => { if (option.value !== value) onChange(option.value) },
        },
        option.label,
      ),
    ),
  )

const TagStub = ({ tone = 'outline', className, children }) =>
  React.createElement('span', { className: className ?? 'cp-tagStub', 'data-tone': tone }, children)

const plugin = factory((name) => {
  if (name === 'react') return React
  if (name === 'react-dom') return ReactDOM
  if (name === '@deepseek-ai/dsh-client-ui-primitives') return { SegmentedControl: SegmentedControlStub, Tag: TagStub }
  throw new Error(`client bundle 只应该 require react / react-dom / ui-primitives，实际要了：${name}`)
})

const renders = new Map()
const faces = new Map()
/** 与宿主渲染器一致:session 作用域槽位的 inject face 收到会话 id 作为位置参数
 *  (ui-renderer/src/client/scoped-slots.tsx 的 runInject 传 binding.key)。 */
const SESSION_SCOPED_SLOTS = new Set(['conversation.hero.options', 'conversation.session.header.actions'])
plugin.apply({
  effect(callback) { return callback() },
  inject(_names, callback) { try { return callback({}) } catch { return () => {} } },
  get() { return undefined },
  slots: {
    inject(_name, callback) { callback() },
    register(options, render) {
      renders.set(options.name, render)
      const injected = SESSION_SCOPED_SLOTS.has(options.name) ? options.inject?.(SLOT_SESSION_ID) : options.inject?.()
      faces.set(options.name, injected ?? {})
      return () => {}
    },
    registerFactory() { return () => {} },
  },
})

/* ── 断言 ─────────────────────────────────────────────────── */

const failures = []
const check = (label, condition, detail) => {
  if (condition) console.log(`  ✔ ${label}`)
  else failures.push(`${label}${detail === undefined ? '' : ` — ${detail}`}`)
}
const flush = async () => {
  await act(async () => { await new Promise((done) => setTimeout(done, 10)) })
}
const click = async (element) => {
  await act(async () => { element?.dispatchEvent(new win.MouseEvent('click', { bubbles: true })) })
  await flush()
}
const mount = async (name) => {
  const element = win.document.createElement('div')
  win.document.body.appendChild(element)
  const root = ReactDOMClient.createRoot(element)
  act(() => { root.render(React.createElement(renders.get(name), faces.get(name))) })
  await flush()
  return element
}
const menus = () => [...win.document.querySelectorAll('.cp-menu')]
const lastMenu = () => menus()[menus().length - 1]

console.log(`bundle: ${bundle}`)

console.log('\n[loading] 快照未到时页头先出')
const loadingHost = win.document.createElement('div')
win.document.body.appendChild(loadingHost)
const loadingRoot = ReactDOMClient.createRoot(loadingHost)
act(() => { loadingRoot.render(React.createElement(renders.get('main'), faces.get('main'))) })
await flush()
const loadingHead = loadingHost.querySelector('header.cp-head')
check('加载中仍显示页头', loadingHead?.querySelector('h1')?.textContent === '上下文档位' && loadingHead?.querySelector('.cp-sub') !== null)
check('加载提示在正文区', loadingHost.querySelector('.cp-scroll > .cp-loading')?.textContent?.includes('正在读取档位与工具目录') === true)
check('正文用骨架卡占位（三张）', loadingHost.querySelectorAll('.cp-skelCard').length === 3, String(loadingHost.querySelectorAll('.cp-skelCard').length))
// 先卸载再放行快照:这份面板始终停在加载帧,不触发工具说明的自动翻译(那个用例要抢首个翻译请求)。
act(() => { loadingRoot.unmount() })
loadingHost.remove()
releaseState?.()
await flush()

console.log('\n[hero] 新会话行 chip')
const hero = await mount('conversation.hero.options')
const heroSeat = hero.querySelector('button.cp-seat')
check('触发器是 seat 结构（含图标/箭头）', heroSeat !== null && heroSeat.querySelector('.cp-seatIcon') !== null && heroSeat.querySelector('.cp-seatChevron') !== null)
check('触发器显示当前档位名与计数', heroSeat?.querySelector('.cp-seatLabel')?.textContent === '完整' && heroSeat?.querySelector('.cp-seatCount')?.textContent === String(tools.length), heroSeat?.textContent)
check('初始未展开且声明了菜单语义', heroSeat?.getAttribute('aria-expanded') === 'false' && heroSeat?.getAttribute('aria-haspopup') === 'menu')
check('新会话行用整尺寸 seat', heroSeat?.getAttribute('data-compact') === null)

await click(heroSeat)
const heroMenu = lastMenu()
const heroRows = [...(heroMenu?.querySelectorAll('.cp-row') ?? [])]
check('点击后展开菜单', heroSeat?.getAttribute('aria-expanded') === 'true' && heroMenu !== undefined)
check('菜单含档位标题行', heroMenu?.querySelector('.cp-menuHead')?.textContent?.includes('本次会话的工具档位') === true)
check('行数 = 不处理 + 两个档位', heroRows.length === 3, String(heroRows.length))
check('只有选中行带勾', heroRows.filter((row) => row.querySelector('svg.cp-rowCheck') !== null).length === 1)
check('选中行 aria-checked 正确', heroRows.find((row) => row.querySelector('.cp-rowName')?.textContent === '完整')?.getAttribute('aria-checked') === 'true')
check('未选中行也留了勾位（计数不跳）', heroRows.find((row) => row.querySelector('.cp-rowName')?.textContent === '精简')?.querySelector('.cp-rowCheck') !== null)

console.log('\n[panel] 配置面板')
const panel = await mount('main')
const profileTabs = [...panel.querySelectorAll('.cp-profileTabs [role="tab"]')]
check('档位行用配置页页签渲染全部档位（与 SMC 页签同款）', profileTabs.length === 2 && profileTabs.map((tab) => tab.textContent).join('/') === '完整/精简', profileTabs.map((tab) => tab.textContent).join('/'))
const profileBar = panel.querySelector('.cp-profileBar')
const nameCard = profileBar?.nextElementSibling
check('档位 tab 栏是裸工具栏（不套卡片），后面紧跟「名称/描述」卡', profileBar !== null && profileBar.classList.contains('cp-card') === false && nameCard?.classList.contains('cp-card') === true && nameCard?.querySelector('.cp-fieldLabel') !== null)
check('未吸顶时栏不带吸顶标记', profileBar?.getAttribute('data-stuck') === null)
check('档位 tab 渲染在吸顶栏里', profileBar?.querySelector('.cp-profileTabs [role="tab"]') !== null)

console.log('\n[panel] 档位顺序左移/右移')
const moveButton = (dir) => panel.querySelector(`.cp-profileBar [data-move="${dir}"]`)
const tabTexts = () => [...panel.querySelectorAll('.cp-profileTabs [role="tab"]')].map((tab) => tab.textContent).join('/')
const activeTab = () => [...panel.querySelectorAll('.cp-profileTabs [role="tab"]')].find((tab) => tab.getAttribute('aria-selected') === 'true')
check('档位栏在新建/删除旁提供左移、右移', moveButton('prev')?.textContent === '左移' && moveButton('next')?.textContent === '右移')
check('首位档位左移禁用、右移可用', moveButton('prev')?.disabled === true && moveButton('next')?.disabled === false)
await click(moveButton('next'))
check('右移把激活档位换到后一位，选中项跟随被移动的档位', tabTexts() === '精简/完整' && activeTab()?.textContent === '完整', tabTexts())
check('移到末位后右移禁用、左移可用', moveButton('next')?.disabled === true && moveButton('prev')?.disabled === false)
check('调整顺序只改草稿，需保存', panel.querySelector('.cp-footNote')?.textContent?.includes('未保存') === true, panel.querySelector('.cp-footNote')?.textContent)
await click(moveButton('prev'))
check('左移恢复原顺序并回到干净草稿', tabTexts() === '完整/精简' && activeTab()?.textContent === '完整' && panel.querySelector('.cp-footNote')?.textContent === '已保存', tabTexts())
const systemCard = [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-msgCardTitle')?.textContent === '系统提示词')
check('system 卡存在', systemCard !== undefined)
check('system 卡不再有提示词来源 tablist', systemCard?.querySelector('[role="tablist"]') == null)
const systemTitleRow = systemCard?.querySelector('.cp-msgTitleRow')
const systemBadge = systemTitleRow?.querySelector('.cp-msgBadge')
check('角色标签跟在标题后面且内容为 role: developer', systemTitleRow?.lastElementChild === systemBadge && systemBadge?.textContent === 'role: developer', systemTitleRow?.innerHTML?.slice(0, 200))
check('卡片不再有 meta 与 footer', panel.querySelector('.cp-msgMeta') === null && panel.querySelector('.cp-msgFoot') === null)
const systemNote = systemCard?.querySelector('.cp-msgNote')?.textContent ?? ''
check('提示不再出现段计数与条件段说明', !systemNote.includes('当前会话装配到') && !systemNote.includes('条件段'))
check('footer 的全局/档位说明已并入提示', systemNote.includes('根会话用自己档位') && systemNote.includes('显式指派的子代理用指派档位') && systemNote.includes('附加规则'))
check('system 卡提示悬停可看注入全文', systemNote.includes('悬停各行可查看当前注入的完整文本'))

console.log('\n[panel] 卡片折叠')
const storedPrefs = () => JSON.parse(win.localStorage.getItem('dsh-session-context-config:panel-prefs') ?? '{}')
const allCards = () => [...panel.querySelectorAll('.cp-msgCard')]
const cardToggle = (card) => card?.querySelector('button.cp-msgToggle')
/** 折叠是否真的生效看计算样式:hidden 属性会被作者样式的 display 盖过(Safari/Chrome 同),
 *  只断言 `.hidden === true` 在真机上可能「箭头收起、正文还摊着」。 */
const displayOf = (element) => (element ? win.getComputedStyle(element).display : null)
check('六张消息/配置卡的卡头都带折叠箭头按钮', allCards().length === 6
  && allCards().every((card) => cardToggle(card)?.getAttribute('aria-expanded') === 'true'), String(allCards().length))
check('折叠按钮用 aria-controls 指向本卡正文', allCards().every((card) => {
  const id = cardToggle(card)?.getAttribute('aria-controls')
  return typeof id === 'string' && id.length > 0 && [...card.querySelectorAll('.cp-msgBody')].some((body) => body.id === id)
}))
check('默认全部展开（data-open=1，正文可见）', allCards().every((card) => card.getAttribute('data-open') === '1'
  && card.querySelector('.cp-msgBody')?.hidden === false))
await click(systemCard?.querySelector('.cp-msgNote'))
check('点卡头（说明文字）即收起：只留卡头、正文隐藏', systemCard?.getAttribute('data-open') === '0'
  && cardToggle(systemCard)?.getAttribute('aria-expanded') === 'false'
  && systemCard?.querySelector('.cp-msgBody')?.hidden === true)
check('收起后正文按 display:none 真正消失', displayOf(systemCard?.querySelector('.cp-msgBody')) === 'none', String(displayOf(systemCard?.querySelector('.cp-msgBody'))))
check('收起状态记进本地显示偏好（不写档位）', storedPrefs()['card:系统提示词'] === false, JSON.stringify(storedPrefs()))
await click(cardToggle(systemCard))
check('再点箭头展开并同步偏好', systemCard?.getAttribute('data-open') === '1'
  && systemCard?.querySelector('.cp-msgBody')?.hidden === false
  && storedPrefs()['card:系统提示词'] === true, JSON.stringify(storedPrefs()))
check('展开后正文重新可见', displayOf(systemCard?.querySelector('.cp-msgBody')) !== 'none', String(displayOf(systemCard?.querySelector('.cp-msgBody'))))

const segmentRows = () => [...(systemCard?.querySelectorAll('.cp-segment') ?? [])]
const rowByText = (text) => segmentRows().find((row) => row.querySelector('.cp-segmentLabel')?.textContent?.includes(text))
const rowByChip = (name) => segmentRows().find((row) => row.querySelector('.cp-codeChip')?.textContent === name)
const prefixRow = () => rowByChip('deployment:persona-prefix')
const suffixRow = () => rowByChip('deployment:persona-suffix')
const fieldLabels = [...panel.querySelectorAll('.cp-fieldLabel')].map((el) => el.textContent)
check('档位名称/描述有可见 label', fieldLabels.join('/') === '名称/描述', fieldLabels.join('/'))
check('前置人设默认开启', prefixRow()?.querySelector('input[type="checkbox"]')?.checked === true)
check('前置覆盖默认关闭、文本不可用', prefixRow()?.nextElementSibling?.querySelector('input')?.checked === false && prefixRow()?.nextElementSibling?.nextElementSibling?.disabled === true)
// 未覆盖时 title 是装配出的部署文本。
check('人设行 title 显示部署文本', prefixRow()?.getAttribute('title') === '部署人设前缀' && suffixRow()?.getAttribute('title') === '部署人设后缀', `${prefixRow()?.getAttribute('title')} / ${suffixRow()?.getAttribute('title')}`)
check('普通段 title 显示装配正文', rowByChip('harness:identity')?.getAttribute('title') === 'You are an AI agent powered by DeepSeek Harness.' && rowByChip('context:file-reference')?.getAttribute('title') === '文件引用规则正文')
const fileRefMeta = rowByChip('context:file-reference')?.querySelector('.cp-segmentMeta')?.textContent ?? ''
check('段体量按估算 token 写「约 N token」', /^约 [\d.]+k? token$/.test(fileRefMeta), fileRefMeta)
await click(prefixRow()?.nextElementSibling?.querySelector('.cp-segmentLabel'))
check('勾选前置覆盖后文本可用', prefixRow()?.nextElementSibling?.nextElementSibling?.disabled === false)
// happy-dom 对「刚从 disabled 解禁的受控 textarea」不投递 React 合成的 input 事件
// (原生监听器能收到,但 React 的 value tracker 不触发 onChange);这里直接调用
// 组件的 onChange 验证 title 契约,textarea 的 DOM 事件接线由自定义文本那条覆盖。
const personaTextarea = prefixRow()?.nextElementSibling?.nextElementSibling
const personaPropsKey = Object.keys(personaTextarea ?? {}).find((key) => key.startsWith('__reactProps'))
await act(async () => {
  personaTextarea?.[personaPropsKey]?.onChange({ target: { value: '新的前置人设' } })
})
await flush()
check('覆盖生效后 title 用草稿文本', prefixRow()?.getAttribute('title') === '新的前置人设', prefixRow()?.getAttribute('title') ?? '')
check('两个槽位分开配置:前置覆盖不影响后缘', suffixRow()?.nextElementSibling?.querySelector('input')?.checked === false)
await click(suffixRow()?.querySelector('.cp-segmentLabel'))
check('关闭后缘槽位只禁用后缘自己的覆盖', suffixRow()?.nextElementSibling?.querySelector('input')?.disabled === true && prefixRow()?.nextElementSibling?.querySelector('input')?.checked === true)
await click(suffixRow()?.querySelector('.cp-segmentLabel'))

check('不再区分人设/宿主/工具小区域', systemCard?.querySelector('.cp-groupLabel') === null)
check('段列表不再包滚动容器', systemCard?.querySelector('.cp-sectionList') === null)
const orderNames = segmentRows().map((row) => row.querySelector('.cp-codeChip')?.textContent).filter(Boolean)
const companionNames = ['tool:read', 'tool:write', 'tool:subagent', 'mcp:zcode-media']
const companionRows = companionNames.map((name) => rowByChip(name))
check(
  '工具引导段与 MCP 服务器指令段以只读行列出（不可单独配置）',
  companionRows.every((row) => row !== undefined && row.querySelector('input[type="checkbox"]')?.disabled === true),
  companionRows.map((row) => row?.textContent ?? '(缺行)').join('|'),
)
const readDetail = rowByChip('tool:read')?.nextElementSibling
check(
  '配套段行带可折叠的「因 tool 注入」明细（默认收起）',
  readDetail?.tagName === 'DETAILS'
    && readDetail.querySelector('summary')?.textContent?.includes('因 tool 注入') === true
    && readDetail.getAttribute('open') === null,
  readDetail?.tagName ?? '(无明细)',
)
// 前缀成员(stagehand_*)必须按工具目录展开:夹具里没有该族工具,明细里就不能出现模式本身
// (不展开会把它当成一个不在目录的工具,整行误报成「不注入」)。
const browserDetail = rowByChip('browser-use:stagehand-native')?.nextElementSibling
check(
  '前缀成员不原样显示模式名（按工具目录展开）',
  browserDetail?.textContent?.includes('stagehand_*') === false,
  browserDetail?.textContent ?? '(无明细)',
)
/* 自动注入的条目(配套段)用正文首行的轨道开关收起:只影响列表显示,不写档位。
   位置与「其他注入消息」的拦截策略同一条规则:卡头不放开关(见 docs/dsh-web-ui.md §8)。 */
const autoSwitch = () => systemCard?.querySelector('.cp-cardPolicy input[role="switch"]')
const autoMeta = () => systemCard?.querySelector('.cp-cardPolicy .cp-segmentMeta')?.textContent ?? ''
const autoTaggedRows = () => segmentRows().filter((row) => [...row.querySelectorAll('.cp-tag')].some((tag) => tag.textContent === '自动'))
const autoCount = autoTaggedRows().length
check('系统提示词卡正文首行有「显示自动注入的条目」开关（轨道开关，默认显示）',
  autoSwitch() !== null
    && autoSwitch()?.checked === true
    && autoSwitch()?.getAttribute('aria-checked') === 'true'
    && autoSwitch()?.classList.contains('cp-switchInput'),
  String(autoSwitch()?.checked))
check('系统提示词卡头里不再有开关（卡头只留标题/说明）',
  systemCard?.querySelector('.cp-msgHead [role="switch"]') === null
    && systemCard?.querySelector('.cp-msgHeadExtra') === null,
  String(systemCard?.querySelector('.cp-msgHead [role="switch"]')))
check('开关旁写明自动注入条目数量与「跟随工具状态」',
  autoCount > 0 && autoMeta() === `共 ${autoCount} 项 · 跟随工具状态`, autoMeta())
const footBeforeHide = panel.querySelector('.cp-footNote')?.textContent
await click(systemCard?.querySelector('.cp-cardPolicy .cp-segmentLabel'))
check('关掉后自动注入条目整体从列表消失，普通段照常在',
  autoTaggedRows().length === 0 && rowByChip('tool:read') === undefined && rowByChip('harness:identity') !== undefined,
  String(autoTaggedRows().length))
check('关掉后开关写「已隐藏 N 项」，不上报注入状态',
  autoMeta() === `已隐藏 ${autoCount} 项`, autoMeta())
check('显隐只是显示偏好：草稿状态不变（不是档位开关）',
  panel.querySelector('.cp-footNote')?.textContent === footBeforeHide
    && storedPrefs()['sections:auto'] === false, String(storedPrefs()['sections:auto']))
await click(systemCard?.querySelector('.cp-cardPolicy .cp-segmentLabel'))
check('再打开恢复自动注入条目并记住偏好',
  autoTaggedRows().length === autoCount
    && rowByChip('tool:read') !== undefined
    && autoMeta() === `共 ${autoCount} 项 · 跟随工具状态`
    && storedPrefs()['sections:auto'] === true,
  autoMeta())

const expectedOrder = [  'harness:identity',
  'deployment:persona-prefix',
  'plan:policy',
  'plan:status',
  'team:policy',
  'tools:ptc-only',
  'context:file-reference',
  'tool:read',
  'tool:write',
  'tool:subagent',
  'mcp:zcode-media',
  'browser-use:stagehand-native',
  'computer-use:dsh-cua',
  'computer-use:cua-driver-native',
  'mcp-resource-servers',
  'tools:sdk',
  'ui:deliverable-file-references',
  'harness:source',
  'app:web-surface',
  'deployment:persona-suffix',
  'session-context-config:contract',
  'session-context-config:request-discipline',
  'session-context-config:tool-output-discipline',
  'session-context-config:context-budget',
  'session-context-config:card-receipt',
  'session-context-config:untrusted-files',
  'session-context-config:custom-text',
]
check('顺序=实际装配顺序（identity 最前、人设后缀收尾、附加规则最后）', orderNames.join('>') === expectedOrder.join('>'), orderNames.join('>'))
const planRow = segmentRows().find((row) => row.textContent?.includes('plan:policy'))
check('计划模式段是只读配套行且当前未出现（绑定工具不在目录）', planRow?.querySelector('input[type="checkbox"]')?.disabled === true && planRow?.textContent?.includes('当前未出现') === true && planRow?.textContent?.includes('已关闭') === false, planRow?.textContent ?? '')
// 配套段即使当前没出现也要占一行(只读):缺行会让人以为根本没有这个配置。
const ptcRow = segmentRows().find((row) => row.textContent?.includes('tools:ptc-only'))
check(
  '未出现的配套段仍占一行（只读 + 当前未出现）',
  ptcRow !== undefined
    && ptcRow.querySelector('input[type="checkbox"]')?.disabled === true
    && ptcRow.querySelector('.cp-segmentMeta')?.textContent === '当前未出现',
  ptcRow?.textContent ?? '(缺行)',
)
const baselineHeading = [...systemCard.querySelectorAll('.cp-sectionTitle')].find((el) => el.textContent.includes('额外注入'))
check('附加规则上方有「额外注入」小标题与说明', baselineHeading?.nextElementSibling?.textContent?.includes('不属于 DSH 自带') === true)
check('每个段行都是 checkbox 前置 + 说明', segmentRows().every((row) => row.firstElementChild?.matches('input[type="checkbox"]') === true && row.querySelector('.cp-segmentDesc') !== null))

const baselineLabels = ['工作契约', '请求纪律', '工具与输出纪律', '上下文与长任务', '卡片回执', '不可信下载', '自定义文本']
const baselineRows = () => baselineLabels.map(rowByText)
const fixedBaselineRows = () => baselineLabels.slice(0, 6).map(rowByText)
check('附加规则前六段各是一行且默认全开', fixedBaselineRows().every((row) => row?.querySelector('input[type="checkbox"]')?.checked === true))
check('附加规则去掉「本档位」标签', baselineRows().every((row) => row?.textContent?.includes('本档位') === false))
check('附加规则行显示估算 token', fixedBaselineRows().every((row) => /^约 .+ token$/.test(row?.querySelector('.cp-segmentMeta')?.textContent ?? '')))
check('自定义文本没有正文时写「空文本不发送」', baselineRows().at(-1)?.querySelector('.cp-segmentMeta')?.textContent === '空文本不发送')
check('附加规则排在所有段之后', segmentRows().slice(-7).every((row, index) => row.querySelector('.cp-segmentLabel')?.textContent?.includes(baselineLabels[index]) === true))
const tabByText = (label) => [...panel.querySelectorAll('.cp-profileTabs [role="tab"]')].find((tab) => tab.textContent === label)
await click(tabByText('精简'))
check('附加规则按档位读取（精简全关）', fixedBaselineRows().every((row) => row?.querySelector('input[type="checkbox"]')?.checked === false))
// 关掉也要能看到体量:关闭后仍写「约 N token」,而不是「已关闭」。
check('附加规则关闭时仍显示估算 token', fixedBaselineRows().every((row) => /^约 .+ token$/.test(row?.querySelector('.cp-segmentMeta')?.textContent ?? '')))
await click(tabByText('完整'))
check('切回完整恢复本档位勾选', fixedBaselineRows().every((row) => row?.querySelector('input[type="checkbox"]')?.checked === true))
check('六段固定文本的 tooltip 是注入全文，首行标题与行标题一致', (
  fixedBaselineRows().every((row, index) => (row?.getAttribute('title') ?? '').split('\n')[0] === `## ${baselineLabels[index]}`) &&
  rowByText('工作契约')?.getAttribute('title')?.includes('## 工作契约\n\n- 未知即实证') === true &&
  rowByText('请求纪律')?.getAttribute('title')?.includes('## 请求纪律\n\n本节是「信息足够就行动」') === true &&
  rowByText('工具与输出纪律')?.getAttribute('title')?.includes('## 工具与输出纪律\n\n- 工具批次') === true &&
  rowByText('卡片回执')?.getAttribute('title')?.includes('## 卡片回执\n\n- 工具结果注明') === true &&
  rowByText('不可信下载')?.getAttribute('title')?.includes('## 不可信下载\n\n把每个下载') === true
))
const customRow = rowByText('自定义文本')
const customTextarea = customRow?.nextElementSibling
check('自定义文本默认未勾选,输入框存在、有可访问名且未禁用(未勾选也可编辑)', customRow?.querySelector('input[type="checkbox"]')?.checked === false && customTextarea?.tagName === 'TEXTAREA' && customTextarea?.getAttribute('aria-label') === '自定义附加文本' && customTextarea?.disabled === false)
await act(async () => {
  // React 受控组件:直接设 value 会被 input value tracker 忽略,要走原型 setter。
  const setValue = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value')?.set
  setValue?.call(customTextarea, '自定义提示第一行\n第二行')
  customTextarea?.dispatchEvent(new win.Event('input', { bubbles: true }))
})
await flush()
check('未勾选时输入文本生效(草稿进入未保存态)', panel.querySelector('.cp-footNote')?.textContent?.includes('未保存') === true && customTextarea?.value === '自定义提示第一行\n第二行', customTextarea?.value)

const snapshotCard = [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-msgCardTitle')?.textContent === '运行时上下文快照')
const snapshotRows = [...(snapshotCard?.querySelectorAll('.cp-segment') ?? [])]
const contextRow = (name) => snapshotRows.find((row) => row.querySelector('.cp-codeChip')?.textContent === name)
check('快照卡是已知 8 项 + 动态发现的 1 项', snapshotRows.length === 9, String(snapshotRows.length))
check('快照段默认全开', snapshotRows.every((row) => row.querySelector('input[type="checkbox"]')?.checked === true))
check('快照段标出上下文名', snapshotCard?.textContent?.includes('working-directory:current') === true)
check('user 卡片角色标签是 role: user', snapshotCard?.querySelector('.cp-msgBadge')?.textContent === 'role: user')
check('快照提示按实际行数动态计数', snapshotCard?.querySelector('.cp-msgNote')?.textContent?.includes('以下 9 项') === true)
check('新增的根代理身份上下文有独立开关', contextRow('subagent:identity') !== undefined)
check('上下文行 title 显示装配正文', contextRow('subagent:identity')?.getAttribute('title') === 'You are the root agent. Your name is "lead".' && contextRow('working-directory:current')?.getAttribute('title')?.includes('Current working directory') === true)
check('未出现的条件上下文显示当前未出现', contextRow('tool:subagent:depth')?.textContent?.includes('当前未出现') === true)
check('第三方上下文按原始 name 自动列入', contextRow('third-party:probe') !== undefined && contextRow('third-party:probe')?.textContent?.includes('第三方插件上下文正文') !== true && contextRow('third-party:probe')?.getAttribute('title') === '第三方插件上下文正文')
const workspaceCard = [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-msgCardTitle')?.textContent === '工作区指令')
check('工作区指令卡有 checkbox + 说明', workspaceCard?.querySelector('.cp-segment input[type="checkbox"]') !== null && workspaceCard?.textContent?.includes('AGENTS.md') === true)
check('工作区指令卡 footer 并入提示', workspaceCard?.querySelector('.cp-msgNote')?.textContent?.includes('已写入会话记录的消息不会被删除') === true)
check('工作区指令行 title 显示最近一次注入正文', workspaceCard?.querySelector('.cp-segment')?.getAttribute('title')?.includes('工作区指令正文') === true)
const timeCard = [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-msgCardTitle')?.textContent === '时间采样')
check('时间采样卡有 checkbox + 说明', timeCard?.querySelector('.cp-segment input[type="checkbox"]') !== null && timeCard?.textContent?.includes('10 分钟') === true)
check('时间采样卡 footer 并入提示', timeCard?.querySelector('.cp-msgNote')?.textContent?.includes('refreshIntervalMs') === true)
check('时间采样行 title 显示最近一次注入正文', timeCard?.querySelector('.cp-segment')?.getAttribute('title')?.includes('Time sampled') === true)
const observedCard = [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-msgCardTitle')?.textContent === '其他注入消息（自动发现）')
const observedRows = [...(observedCard?.querySelectorAll('.cp-segment') ?? [])]
check('自动发现的注入消息卡存在', observedCard !== undefined)
check('自动清单只统计当前档位', observedCard?.querySelector('.cp-msgNote')?.textContent?.includes('使用当前档位') === true)
check('自动清单排除已知两条通道', observedCard?.textContent?.includes('agent-instructions') !== true && observedCard?.textContent?.includes('time-context') !== true)
check('自动清单列出第三方 kind 与次数', observedCard?.textContent?.includes('skill-catalog') === true && observedCard?.textContent?.includes('2 次') === true)
// 2 行观察到的 kind + 1 行已记录的 kind(没有 live 会话观察到它,只存在于 profile.channels)。
check('自动清单每行可按 kind 关闭', observedRows.length === 3 && observedRows.every((row) => row.querySelector('input[type="checkbox"]') !== null), String(observedRows.length))
check('自动清单行 title 显示最近一次正文', observedRows.find((row) => row.textContent?.includes('skill-catalog'))?.getAttribute('title') === '- demo: 示例技能')
const recordedRow = observedRows.find((row) => row.textContent?.includes('goal-round-driver'))
check('已记录的 kind 即使没观察到也占一行,并标出它是放行还是拦截',
  recordedRow?.textContent?.includes('已放行') === true
    && recordedRow?.querySelector('input[type="checkbox"]')?.checked === true
    && recordedRow?.querySelector('.cp-segmentMeta')?.textContent === '未观察到',
  recordedRow?.textContent ?? '(缺行)')
/* 正文首行的轨道开关是「新类型默认怎么办」的策略开关:只写档位,不影响已记录的 kind。 */
const policySwitch = () => observedCard?.querySelector('.cp-cardPolicy input[role="switch"]')
const policyMeta = () => observedCard?.querySelector('.cp-cardPolicy .cp-segmentMeta')?.textContent
check('自动清单正文首行有「新发现的类型默认拦截」开关（轨道开关，默认放行）',
  policySwitch() !== null
    && policySwitch()?.getAttribute('role') === 'switch'
    && policySwitch()?.checked === false
    && policySwitch()?.classList.contains('cp-switchInput')
    && observedCard?.querySelector('.cp-cardPolicy .cp-segmentLabel')?.textContent === '新发现的类型默认拦截'
    && policyMeta() === '新类型默认放行',
  String(policyMeta()))
check('自动清单卡头里不再有开关', observedCard?.querySelector('.cp-msgHead [role="switch"]') === null)
await click(observedCard?.querySelector('.cp-cardPolicy .cp-segmentLabel'))
check('打开后写明新类型默认拦截，并进入未保存态',
  policySwitch()?.checked === true
    && policySwitch()?.getAttribute('aria-checked') === 'true'
    && policyMeta() === '新类型默认拦截'
    && panel.querySelector('.cp-footNote')?.textContent?.includes('未保存') === true,
  String(policyMeta()))
check('策略开关不回改已记录的 kind', recordedRow?.querySelector('input[type="checkbox"]')?.checked === true)
/* 卡级开关区与下方内容之间的分割线:上下留白必须相等(硬规则,docs/dsh-web-ui.md §8)。
   两张卡共用同一个 `.cp-cardPolicy`,逐卡按计算样式比,直接钉住「上 8px / 下 2px」那种
   不对称不会回来;顺带证明两卡的卡级开关是同一份版式,不是各写一套。 */
const policyDivider = (card) => {
  const element = card?.querySelector('.cp-cardPolicy')
  // 缺这一块时按 NaN 报(断言失配给出可读的 `NaN/NaN`),不要让 getComputedStyle(null) 直接抛错
  // 把整份冒烟中断在总结之前。
  if (!element) return { bottom: Number.NaN, margin: Number.NaN }
  const style = win.getComputedStyle(element)
  return { bottom: Number.parseFloat(style.paddingBottom), margin: Number.parseFloat(style.marginBottom) }
}
check('两张卡的卡级开关都走同一份版式（正文首行 + 分割线）',
  systemCard?.querySelector('.cp-cardPolicy') !== null && observedCard?.querySelector('.cp-cardPolicy') !== null)
check('卡级开关下方的分割线上下留白相等', [systemCard, observedCard].every((card) => {
  const size = policyDivider(card)
  return size.bottom === size.margin && size.bottom > 0
}), [systemCard, observedCard].map((card) => { const size = policyDivider(card); return `${size.bottom}/${size.margin}` }).join(' '))
const observedSkillRow = observedRows.find((row) => row.textContent?.includes('skill-catalog'))
await click(observedSkillRow?.querySelector('.cp-segmentLabel'))
check('关闭 kind 后 checkbox 变灰且仍保留在清单', observedSkillRow?.querySelector('input[type="checkbox"]')?.checked === false)
const kindInput = observedCard?.querySelector('input[aria-label="手动添加 source.kind"]')
const kindPropsKey = Object.keys(kindInput ?? {}).find((key) => key.startsWith('__reactProps'))
await act(async () => {
  kindInput?.[kindPropsKey]?.onChange({ target: { value: 'manual-kind' } })
})
await flush()
await click(observedCard?.querySelector('.cp-kindAddBtn'))
const manualRow = [...(observedCard?.querySelectorAll('.cp-segment') ?? [])].find((row) => row.textContent?.includes('manual-kind'))
check('可以手动输入 kind 并生成关闭行', manualRow !== undefined && manualRow.textContent?.includes('已拦截') === true && manualRow.querySelector('input[type="checkbox"]')?.checked === false)
const catalogHeading = [...panel.querySelectorAll('.cp-sectionTitle')].find((el) => el.textContent === '工具目录')
check('工具目录上方有分区标题与说明', catalogHeading?.nextElementSibling?.textContent?.includes('工具引导段（tool:*）') === true)
const toolRowEl = panel.querySelector('.cp-tool')
const stateTabs = [...(toolRowEl?.querySelectorAll('[role="tab"]') ?? [])]
const toolByName = (name) => [...panel.querySelectorAll('.cp-tool')].find((row) => row.querySelector('.cp-nm')?.textContent === name)
check('工具状态是四元分段选择', stateTabs.length === 4 && stateTabs.filter((tab) => tab.getAttribute('aria-selected') === 'true').length === 1)
check('工具行固定为 名字(含标签)/描述/状态 三列', toolRowEl?.children.length === 3, String(toolRowEl?.children.length))
check('名字与状态标签同在一个单元格', toolRowEl?.querySelector('.cp-nameCell .cp-nm')?.textContent === 'read')
check('工具行状态选项顺序为 开启/关闭/延迟/默认', stateTabs.map((tab) => tab.textContent).join(',') === '开启,关闭,延迟,默认', stateTabs.map((tab) => tab.textContent).join(','))
check('每个状态选项都带原生说明', stateTabs.every((tab) => (tab.getAttribute('title') ?? '').length > 0), stateTabs.map((tab) => tab.getAttribute('title')).join('|'))
check('每个工具都显示最终状态标签（开启 / success）', toolRowEl?.querySelector('.cp-stateTag')?.textContent === '开启' && toolRowEl?.querySelector('.cp-stateTag [data-tone]')?.getAttribute('data-tone') === 'success')
check('状态标签带同色描边', toolRowEl?.querySelector('.cp-stateTag .cp-stateTagInner') !== null)
check('状态标签旁并排 token 标签（默认描边灰，写「约 N token」）', toolRowEl?.querySelector('.cp-tokenTag')?.textContent === '约 80 token' && toolRowEl?.querySelector('.cp-tokenTag [data-tone]')?.getAttribute('data-tone') === 'outline', toolRowEl?.querySelector('.cp-tokenTag')?.textContent)
check('token 标签是状态标签的兄弟节点、不再有独立成本列', toolRowEl?.querySelector('.cp-nameLine > .cp-stateTag + .cp-tokenTag') !== null && toolRowEl?.querySelector('.cp-cost') === null)
check('工具行显示来源短名与完整依据', toolRowEl?.querySelector('.cp-source')?.textContent === '来源 · 文件工具' && toolRowEl?.querySelector('.cp-source')?.getAttribute('title')?.includes('@deepseek-ai/dsh-tool-fs') === true)
check('没有来源的工具显示未识别', toolByName('write')?.querySelector('.cp-source')?.textContent === '来源 · 未识别')
check('组状态复用同一分段选择', panel.querySelector('.cp-groupHead [role="tablist"]') !== null)
const groupHint = panel.querySelector('.cp-groupHead .cp-hintIcon')
check('组头有说明标记并带四态总说明', groupHint !== null && (groupHint?.getAttribute('title') ?? '').includes('默认'), groupHint?.getAttribute('title') ?? '')
check('组标题不再有「摘要」入口与摘要输入', !panel.textContent.includes('目录摘要') && panel.querySelectorAll('.cp-groupHead .cp-link').length === 0)
check('工具目录非空时不显示空目录告警', ![...panel.querySelectorAll('.cp-cardTitle')].some((el) => el.textContent === '工具目录'))

console.log('\n[panel] 工具组卡片折叠')
const groupCardOf = (title) => [...panel.querySelectorAll('.cp-groupCard')].find((card) => card.querySelector('.cp-groupName')?.textContent === title)
const filesCard = () => groupCardOf('文件')
check('工具组卡片同样走折叠卡头（默认展开 + 折叠按钮）', filesCard()?.getAttribute('data-open') === '1'
  && filesCard()?.querySelector('button.cp-msgToggle')?.getAttribute('aria-expanded') === 'true')
check('组状态分段留在卡头里（右侧控件区）', filesCard()?.querySelector('.cp-groupHeadActions [role="tablist"]') !== null)
await click([...(filesCard()?.querySelectorAll('.cp-groupHeadActions [role="tab"]') ?? [])].find((tab) => tab.getAttribute('aria-selected') === 'true'))
check('点组状态控件不会连带折叠卡头', filesCard()?.getAttribute('data-open') === '1')
await click(filesCard()?.querySelector('.cp-groupName'))
check('点组卡头收起：只留卡头、组内工具行隐藏', filesCard()?.getAttribute('data-open') === '0'
  && filesCard()?.querySelector('.cp-groupBody')?.hidden === true
  && filesCard()?.querySelector('.cp-groupBody .cp-tool') !== null
  && storedPrefs()['group:files'] === false, JSON.stringify(storedPrefs()))
check('收起后组卡正文按 display:none 真正消失', displayOf(filesCard()?.querySelector('.cp-groupBody')) === 'none', String(displayOf(filesCard()?.querySelector('.cp-groupBody'))))
await click(filesCard()?.querySelector('.cp-groupName'))
check('再点组卡头展开并同步偏好', filesCard()?.getAttribute('data-open') === '1'
  && filesCard()?.querySelector('.cp-groupBody')?.hidden === false
  && storedPrefs()['group:files'] === true, JSON.stringify(storedPrefs()))
check('展开后组卡正文重新可见', displayOf(filesCard()?.querySelector('.cp-groupBody')) !== 'none', String(displayOf(filesCard()?.querySelector('.cp-groupBody'))))
const mcpCard = [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-groupName')?.textContent === 'MCP')
const mcpRowNames = [...(mcpCard?.querySelectorAll('.cp-tool') ?? [])].map((row) => row.querySelector('.cp-nm')?.textContent)
check(
  'MCP 组的共享资源工具列在组头下、server 块之前',
  mcpCard?.textContent?.includes('资源访问') === true
    && mcpRowNames.join(',') === 'list_mcp_resource_templates,list_mcp_resources,read_mcp_resource,mcp__docs__search',
  mcpRowNames.join(','),
)

console.log('\n[tool state] 生效状态标签')
const stateText = (row) => row?.querySelector('.cp-stateTag')?.textContent
check('未被改写时无 tooltip', toolByName('read')?.querySelector('.cp-stateTag')?.getAttribute('title') === null)
await click([...panel.querySelectorAll('.cp-groupHead [role="tab"]')].find((tab) => tab.textContent === '延迟'))
const shiftTag = toolByName('read')?.querySelector('.cp-stateTag')
check('组改写生效状态时,标签紧跟在工具名右侧', shiftTag?.previousElementSibling?.classList.contains('cp-nm') === true)
check('标签显示最终状态（延迟）且用告警色调', stateText(toolByName('read')) === '延迟' && shiftTag?.firstElementChild?.getAttribute('data-tone') === 'warning', stateText(toolByName('read')))
const deferTokenTexts = [...(toolByName('read')?.querySelectorAll('.cp-tokenTag') ?? [])].map((el) => el.textContent)
check(
  '延迟生效时把初始占用并进同一枚标签（Host 给的占位成本，不按总占用重算）',
  deferTokenTexts.length === 1 && deferTokenTexts[0] === '约 80 → 30 token',
  deferTokenTexts.join('|'),
)
check('被改写时 tooltip 说明本行选择', shiftTag?.getAttribute('title')?.includes('本行选择：默认') === true, shiftTag?.getAttribute('title') ?? '')
check('右侧按钮组旁不再有生效列', toolByName('read')?.querySelector('.cp-shift') === null)
await click([...(toolByName('read')?.querySelectorAll('[role="tab"]') ?? [])].find((tab) => tab.textContent === '延迟'))
check('行内选择与生效一致时仍显示标签,只是不再有 tooltip', stateText(toolByName('read')) === '延迟' && toolByName('read')?.querySelector('.cp-stateTag')?.getAttribute('title') === null)
check('换成隐藏时用中性色调', (await (async () => {
  await click([...(toolByName('read')?.querySelectorAll('[role="tab"]') ?? [])].find((tab) => tab.textContent === '关闭'))
  return stateText(toolByName('read')) === '关闭' && toolByName('read')?.querySelector('.cp-stateTag [data-tone]')?.getAttribute('data-tone') === 'neutral'
})()))
await click([...(toolByName('read')?.querySelectorAll('[role="tab"]') ?? [])].find((tab) => tab.textContent === '默认'))
await click([...panel.querySelectorAll('.cp-groupHead [role="tab"]')].find((tab) => tab.textContent === '默认'))

console.log('\n[translate] 工具说明切换')
const storedLang = () => JSON.parse(win.localStorage.getItem('dsh-session-context-config:tool-lang') ?? '{}')
const writeRow = toolByName('write')
check('默认显示内置中文', writeRow?.querySelector('.cp-zhText')?.textContent === '创建或完整替换一个 UTF-8 文本文件。' && writeRow?.querySelector('.cp-trBtn')?.textContent === '文A')
await click(writeRow?.querySelector('.cp-trBtn'))
check('点一下切回原文', writeRow?.querySelector('.cp-zhText')?.textContent === 'Create or fully replace a UTF-8 text file.')
await click(writeRow?.querySelector('.cp-trBtn'))
check('再点切回中文且不发翻译请求', writeRow?.querySelector('.cp-zhText')?.textContent === '创建或完整替换一个 UTF-8 文本文件。' && translateCalls.filter((text) => text.includes('Create or fully replace')).length === 0)
check('切换后的语言偏好被记住', storedLang().write === 'zh', JSON.stringify(storedLang()))
const readRow = toolByName('read')
check('未知工具默认自动翻译并进入 loading', readRow?.querySelector('.cp-trBtn')?.textContent === '翻译中…' && readRow?.querySelector('.cp-zhText')?.textContent === 'Read a file')
check('描述正文与「文A」按钮同在 .cp-zhLine 内（多行描述不把按钮挤到下一行）',
  readRow?.querySelector('.cp-zhLine > .cp-zhText') !== null && readRow?.querySelector('.cp-zhLine > .cp-trBtn') !== null)
await act(async () => { pendingTranslate?.('读取一个文件。'); await new Promise((done) => setTimeout(done, 10)) })
await flush()
check('未知工具译完默认显示中文', readRow?.querySelector('.cp-zhText')?.textContent === '读取一个文件。' && readRow?.querySelector('.cp-trBtn')?.textContent === '文A')
await click(readRow?.querySelector('.cp-trBtn'))
check('未知工具可切回原文并记住', readRow?.querySelector('.cp-zhText')?.textContent === 'Read a file' && storedLang().read === 'source')
await click(readRow?.querySelector('.cp-trBtn'))
check('再切中文不重复请求', readRow?.querySelector('.cp-zhText')?.textContent === '读取一个文件。' && translateCalls.filter((text) => text === 'Read a file').length === 1)
const failedRow = toolByName('tool_01')
check('翻译失败时把 Host 返回的原因整行显示在描述下方，按钮提示「重试翻译」',
  failedRow?.querySelector('.cp-trErr')?.textContent === '翻译失败：未配置默认模型，无法自动翻译'
    && failedRow?.querySelector('.cp-trBtn')?.getAttribute('title') === '重试翻译',
  failedRow?.querySelector('.cp-trErr')?.textContent ?? '(无错误行)')
await click(failedRow?.querySelector('.cp-trBtn'))
check('点「文A」重试成功后清掉错误行并显示译文',
  failedRow?.querySelector('.cp-trErr') === null
    && failedRow?.querySelector('.cp-zhText')?.textContent === '译：Generated tool 1',
  failedRow?.querySelector('.cp-zhText')?.textContent ?? '')
const chineseRow = toolByName('list_mcp_resources')
check(
  '描述本来就是中文时直接显示、不翻译、不显示「文A」',
  chineseRow?.querySelector('.cp-zhText')?.textContent === '列出 MCP 服务器中可用的资源。'
    && chineseRow?.querySelector('.cp-trBtn') === null
    && !translateCalls.some((text) => text.includes('列出 MCP')),
)

await click(baselineRows()[0]?.querySelector('.cp-segmentLabel'))
check('关掉工作契约后按钮进入未保存态', panel.querySelector('.cp-footNote')?.textContent?.includes('未保存') === true)

const behaviorCard = () => [...panel.querySelectorAll('.cp-card')].find((card) => card.querySelector('.cp-msgCardTitle')?.textContent === 'DSH 默认行为')
const behaviorSwitches = () => [...(behaviorCard()?.querySelectorAll('input[role="switch"]') ?? [])]
check('默认行为卡走统一卡头（标题 + 说明 + 分割线），且不带 role 徽标', behaviorCard()?.querySelector('.cp-msgHead') !== null
  && behaviorCard()?.querySelector('.cp-msgNote') !== null
  && behaviorCard()?.querySelector('.cp-msgBadge') === null)
const cardsNow = [...panel.querySelectorAll('.cp-card')]
check('默认行为卡排在系统提示词卡之前', cardsNow[cardsNow.indexOf(behaviorCard()) + 1]?.querySelector('.cp-msgCardTitle')?.textContent === '系统提示词')
check('八条行为开关默认关闭（保持宿主默认行为），且是 role=switch 不是复选行', behaviorSwitches().length === 8
  && behaviorSwitches().every((input) => input.checked === false && input.getAttribute('role') === 'switch' && input.getAttribute('aria-checked') === 'false'))
check('行为开关用轨道样式（cp-switchInput）', behaviorSwitches().every((input) => input.classList.contains('cp-switchInput')))
check('状态文案紧跟标题（段/上下文与行为行共用 cp-segmentMeta，提问行用 cp-askMeta）',
  behaviorCard()?.querySelectorAll('.cp-segmentMeta').length === 7
  && behaviorCard()?.querySelector('.cp-askMeta') !== null
  && behaviorCard()?.querySelector('.cp-behaviorMeta') === null)
check('新增工具参数引号错位修复开关', [...(behaviorCard()?.querySelectorAll('.cp-segmentLabel') ?? [])]
  .some((label) => label.textContent === '工具参数引号错位修复'))
check('新增子代理继承当前档位开关', [...(behaviorCard()?.querySelectorAll('.cp-segmentLabel') ?? [])]
  .some((label) => label.textContent === '子代理继承当前档位'))
const askRow = () => behaviorCard()?.querySelector('.cp-askRow')
check('调整 ask_user_question 超时时间：标题带实际工具名，开关右侧写实际生效效果（不介入时只写宿主原样）', askRow()?.querySelector('.cp-askLabel')?.textContent === '调整 ask_user_question 超时时间'
  && askRow()?.querySelector('.cp-askMeta')?.textContent === '不介入，宿主原样', askRow()?.querySelector('.cp-askMeta')?.textContent)
check('校验通过时不显示任何状态行', askRow()?.querySelector('.cp-askHint') === null && askRow()?.querySelector('.cp-askWarn') === null)
check('说明文案指向下方秒数框，不再说「右侧」', askRow()?.querySelector('.cp-askDesc')?.textContent?.includes('下方秒数框') === true)
check('不介入时秒数框禁用（此时秒数不生效）', askRow()?.querySelector('.cp-askSeconds')?.disabled === true)
await click(askRow()?.querySelector('.cp-askLabel'))
check('开启后右侧显示不会超时，秒数框可编辑', askRow()?.querySelector('.cp-askMeta')?.textContent === '不会超时，断线可恢复'
  && askRow()?.querySelector('.cp-askSeconds')?.disabled === false && behaviorSwitches()[4]?.checked === true,
askRow()?.querySelector('.cp-askMeta')?.textContent)
// 受控 number 输入同样要绕过 React 的 value tracker:原型 setter 改值再派发 input。
const typeSeconds = async (text) => {
  const input = askRow()?.querySelector('.cp-askSeconds')
  await act(async () => {
    // React 受控组件:直接设 value 会被 input value tracker 忽略,要走原型 setter。
    Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set?.call(input, text)
    input?.dispatchEvent(new win.Event('input', { bubbles: true }))
  })
  await flush()
}
await typeSeconds('300')
check('开启后秒数可修改并保存，开关保持开启', askRow()?.querySelector('.cp-askMeta')?.textContent === '300 秒后返回 pending'
  && askRow()?.querySelector('.cp-askSeconds')?.value === '300' && behaviorSwitches()[4]?.checked === true,
askRow()?.querySelector('.cp-askMeta')?.textContent)
// 超时后的落地方式:只有填了秒数才有意义(留空 = 永不超时);缺省「等待用户」= 宿主 timed 工具原语义。
const askModeRow = () => askRow()?.querySelector('[data-ask-mode]')
const askModeTab = (text) => [...(askModeRow()?.querySelectorAll('[role="tab"]') ?? [])].find((tab) => tab.textContent === text)
check('填了秒数才出现「超时后」选择，缺省「等待用户」',
  askModeRow()?.getAttribute('data-ask-mode') === 'pending' && askModeTab('等待用户')?.getAttribute('aria-selected') === 'true')
await click(askModeTab('采用推荐项'))
check('选「采用推荐项」后状态文案跟着变', askRow()?.querySelector('.cp-askMeta')?.textContent === '300 秒后采用推荐项',
  askRow()?.querySelector('.cp-askMeta')?.textContent)
await typeSeconds('')
check('清空秒数 = 不设期限，开关仍开启', askRow()?.querySelector('.cp-askMeta')?.textContent === '不会超时，断线可恢复'
  && askRow()?.querySelector('.cp-askSeconds')?.value === '' && behaviorSwitches()[4]?.checked === true,
askRow()?.querySelector('.cp-askMeta')?.textContent)
check('永不超时时「超时后」选择隐藏（没有超时后可言）', askModeRow() === null)
await click(behaviorCard()?.querySelectorAll('.cp-segmentLabel')[0])
check('打开第一项后开关与 aria-checked 同步', behaviorSwitches()[0]?.checked === true && behaviorSwitches()[0]?.getAttribute('aria-checked') === 'true')

// 数量口径:全页统一按估算 token 写「约 N token」,字符数与 ≈ 前缀都不再上文案。
const tokenChips = [...panel.querySelectorAll('.cp-mini')].map((el) => el.textContent ?? '').filter((text) => text.includes('token'))
check('档位摘要的 token 写「约 N token」', tokenChips.length > 0 && tokenChips.every((text) => /^约 .+ token$/.test(text)), tokenChips.join('|'))
check('页面不再出现 ≈ 前缀', !panel.textContent?.includes('≈'), String(panel.textContent?.length))
check('体量标签不再出现「N 字」', !/\d+ 字/.test(panel.textContent ?? ''))

const footButton = (label) => [...panel.querySelectorAll('.cp-foot button')].find((button) => button.textContent === label)
await click(footButton('重新读取'))
check('重新读取丢弃全部未保存改动', panel.querySelector('.cp-footNote')?.textContent === '已保存'
  && baselineRows()[0]?.querySelector('input[type="checkbox"]')?.checked === true
  && behaviorSwitches().every((input) => input.checked === false), panel.querySelector('.cp-footNote')?.textContent)

console.log('\n[panel] 新建档位下拉')
const panelMenu = await mount('main')
const newProfileButton = [...panelMenu.querySelectorAll('button')].find((button) => button.textContent?.includes('+ 新建档位'))
check('新建按钮带下拉提示', newProfileButton?.getAttribute('aria-haspopup') === 'menu' && newProfileButton?.textContent?.includes('▾') === true, newProfileButton?.textContent)
const tabsBeforeMenu = panelMenu.querySelectorAll('.cp-profileTabs [role="tab"]').length
// React 从 mouseover 合成 onMouseEnter,与 header chip 的悬停测试同一手法。
await act(async () => { newProfileButton?.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true })) })
await flush()
const presetMenu = lastMenu()
check('悬停展开内置预设菜单', presetMenu?.textContent?.includes('从插件内置预设新建') === true)
const presetRows = [...(presetMenu?.querySelectorAll('.cp-row') ?? [])]
check('菜单列出插件内置预设', presetRows.length === 2 && presetRows.map((row) => row.querySelector('.cp-rowName')?.textContent).join('/') === 'Lite/Zen', presetRows.map((row) => row.querySelector('.cp-rowName')?.textContent).join('/'))
await click(presetRows.find((row) => row.querySelector('.cp-rowName')?.textContent === 'Lite'))
const tabsAfterCopy = [...panelMenu.querySelectorAll('.cp-profileTabs [role="tab"]')]
check('选中预设后复制为新档位并选中', tabsAfterCopy.length === tabsBeforeMenu + 1 && tabsAfterCopy.some((tab) => tab.textContent === 'Lite'), tabsAfterCopy.map((tab) => tab.textContent).join('/'))
check('复制只改草稿,保存前不碰已安装档位', panelMenu.querySelector('.cp-footNote')?.textContent?.includes('未保存') === true)

const panelBlank = await mount('main')
const blankButton = [...panelBlank.querySelectorAll('button')].find((button) => button.textContent?.includes('+ 新建档位'))
await click(blankButton)
const blankTabs = [...panelBlank.querySelectorAll('.cp-profileTabs [role="tab"]')]
check('直接点击按钮 = 全启用预设新建', blankTabs.length === 3 && blankTabs.some((tab) => tab.textContent === '档位 3'), blankTabs.map((tab) => tab.textContent).join('/'))

console.log('\n[session header] 会话头部 chip')
// 回归守卫:sessionId 只能来自槽位渲染器传入的位置参数,不能依赖 ctx.sessions
// (假 ctx 已不提供 sessions,改回 ctx.sessions 这条路这里会直接渲染不出 seat)。
check('inject face 从槽位参数拿到 sessionId', faces.get('conversation.session.header.actions')?.sessionId === SLOT_SESSION_ID, JSON.stringify(faces.get('conversation.session.header.actions')))
const header = await mount('conversation.session.header.actions')
const headerSeat = header.querySelector('button.cp-seat')
check('触发器渲染', headerSeat?.querySelector('.cp-seatLabel')?.textContent === '完整')
const expectedOn = sessionState.tools.filter((tool) => tool.state === 'on').length
check('挂载即显示注入计数（不必先点开）', headerSeat?.querySelector('.cp-seatCount')?.textContent === String(expectedOn), headerSeat?.querySelector('.cp-seatCount')?.textContent)
check('会话头部用紧凑变体（与「模式」标签同字号同色）', headerSeat?.getAttribute('data-compact') === '1' && headerSeat?.querySelector('.cp-seatIcon')?.getAttribute('width') === '14')
const headerStyle = win.getComputedStyle(headerSeat)
check('紧凑变体 = 12px 字号 / 22px 高', headerStyle.fontSize === '12px' && headerStyle.height === '22px', `${headerStyle.fontSize} / ${headerStyle.height}`)
check('新会话行仍是整尺寸 13px', win.getComputedStyle(heroSeat).fontSize === '13px', win.getComputedStyle(heroSeat).fontSize)
// 悬停不展开：React 从 mouseover 合成 onMouseEnter，所以用 mouseover 模拟。
const menusBeforeHover = win.document.querySelectorAll('.cp-menu').length
await act(async () => { headerSeat?.dispatchEvent(new win.MouseEvent('mouseover', { bubbles: true })) })
await flush()
check('悬停不展开（只点击触发）', headerSeat?.getAttribute('aria-expanded') === 'false' && win.document.querySelectorAll('.cp-menu').length === menusBeforeHover)
await click(headerSeat)
const headerMenu = lastMenu()
const headerRows = [...(headerMenu?.querySelectorAll('.cp-row') ?? [])]
const statusRows = headerMenu?.querySelectorAll('.cp-statusRow') ?? []
check('状态块 = 摘要行 + 全部工具（不截断）', statusRows.length === tools.length + 1, String(statusRows.length))
check('工具清单有独立滚动区', headerMenu?.querySelector('.cp-tools') !== null)
check('不再出现「另外 N 个」截断提示', headerMenu?.textContent?.includes('另外') !== true)
check('状态块与选项之间有分隔线', headerMenu?.querySelector('.cp-menuSep') !== null)
check('选项行完整', headerRows.length === 3)
await click(headerRows.find((row) => row.querySelector('.cp-rowName')?.textContent === '精简'))
check('点档位后出现确认块', lastMenu()?.textContent?.includes('确认切换？') === true)

console.log('\n[session header] 档位名以实时状态为准')
// 快照整页共享:本会话若在快照之后创建,sessions 里就没有它。此时标签必须跟
// /api/session 的实时 profileId 走,不能回落 lastUsedId(实测 fork 后显示「Chat」,
// 而实际生效的是「完整」)。
const savedSessions = snapshot.sessions
snapshot.sessions = {}
sessionState.profileId = 'lean'
const headerStale = await mount('conversation.session.header.actions')
const staleLabel = headerStale.querySelector('button.cp-seat .cp-seatLabel')?.textContent
check('快照缺本会话时标签取实时 profileId', staleLabel === '精简', staleLabel)
sessionState.subagent = true
sessionState.inherited = true
const childHeader = await mount('conversation.session.header.actions')
check('子代理显示继承来源', childHeader.querySelector('.cp-seatLabel')?.textContent === '继承 · 精简')
sessionState.profileName = '实时档位名'
const liveNameHeader = await mount('conversation.session.header.actions')
check('实时状态优先用 Host 现算的档位名', liveNameHeader.querySelector('.cp-seatLabel')?.textContent === '继承 · 实时档位名')
delete sessionState.profileName
await click(childHeader.querySelector('button.cp-seat'))
check('子代理工具状态可读，切档入口隐藏', lastMenu()?.querySelectorAll('.cp-statusRow').length === tools.length + 1 && lastMenu()?.querySelectorAll('.cp-row').length === 0)
await click(childHeader.querySelector('button.cp-seat'))
delete sessionState.inherited
const missingSourceHeader = await mount('conversation.session.header.actions')
check('子代理缺 inherited 字段时保守显示指派而非误判继承', missingSourceHeader.querySelector('.cp-seatLabel')?.textContent === '指派 · 精简')
sessionState.inherited = false
const assignedHeader = await mount('conversation.session.header.actions')
check('显式指派不显示为继承', assignedHeader.querySelector('.cp-seatLabel')?.textContent === '指派 · 精简')
delete sessionState.inherited
delete sessionState.subagent
snapshot.sessions = savedSessions
delete sessionState.profileId

console.log('\n[session header] 未套用档位')
// 未套用(applied=false + 非空白):弹层首行换成一句状态说明,逐行工具标「原样」,
// 不能再打印「开启/延迟/关闭」那组会被读成「某个档位生效了」的数字。
sessionState.applied = false
sessionState.blank = false
const headerUntouched = await mount('conversation.session.header.actions')
await click(headerUntouched.querySelector('button.cp-seat'))
const untouchedMenu = lastMenu()
const untouchedRows = [...(untouchedMenu?.querySelectorAll('.cp-statusRow') ?? [])]
const untouchedCells = untouchedRows.slice(1).map((row) => row.querySelector('.cp-st')?.textContent)
check('未套用:首行是状态说明而不是三态数字', untouchedRows[0]?.textContent?.includes('未套用档位') === true, untouchedRows[0]?.textContent)
check('未套用:每个工具都标「原样」', untouchedCells.length === tools.length && untouchedCells.every((text) => text === '原样'), untouchedCells.join(','))

console.log('\n[session header] 历史快照与读取失败')
await click(headerUntouched.querySelector('button.cp-seat'))
const originalStatus = sessionState
const capturedAt = Date.UTC(2026, 10, 19, 9, 10, 11)
sessionState = { ...originalStatus, archived: true, capturedAt, applied: true, profileId: 'standard', profileName: '当时的档位' }
const historySeat = headerUntouched.querySelector('button.cp-seat')
await click(historySeat)
check('历史根会话保留旧名称和快照工具数', historySeat.querySelector('.cp-seatLabel')?.textContent === '历史 · 当时的档位' && historySeat.querySelector('.cp-seatCount')?.textContent === String(expectedOn))
check('历史工具状态只读并显示记录时间', lastMenu()?.textContent.includes(new Date(capturedAt).toLocaleString('zh-CN')) && lastMenu()?.textContent.includes('历史快照 · 只读') && lastMenu()?.querySelectorAll('.cp-statusRow').length === tools.length + 1 && !lastMenu()?.querySelector('.cp-row'))
await click(historySeat)
sessionState = { ...sessionState, subagent: true, inherited: true, profileName: null }
await click(historySeat)
check('历史子代理不回落现有档位名', historySeat.querySelector('.cp-seatLabel')?.textContent === '历史 · 继承 · standard' && !lastMenu()?.querySelector('.cp-row'))
await click(historySeat)
sessionState = { ok: true, sessionId: SLOT_SESSION_ID, unavailable: true, tools: [], applied: false, profileId: null, blank: false }
await click(historySeat)
check('无历史快照不显示虚假计数和选项', historySeat.querySelector('.cp-seatLabel')?.textContent === '无历史快照' && !historySeat.querySelector('.cp-seatCount') && lastMenu()?.textContent.includes('此会话没有历史工具快照') && !lastMenu()?.querySelector('.cp-row, .cp-statusRow'))
await click(historySeat)
sessionState = null
await click(historySeat)
check('读取错误与无历史区分，不能切档', historySeat.querySelector('.cp-seatLabel')?.textContent === '读取失败' && !historySeat.querySelector('.cp-seatCount') && lastMenu()?.textContent.includes('读取失败，请重新打开') && !lastMenu()?.querySelector('.cp-row, .cp-statusRow'))
await click(historySeat)
sessionState = originalStatus
await click(historySeat)
check('重试成功恢复实时根会话切档入口', lastMenu()?.querySelectorAll('.cp-row').length === 3)
await click(historySeat)

// 打开面板即重读:快照里的工具目录是宿主动态生成的,不能停在页面早期那份旧数据上。
// 给假快照追加一个新注册的 MCP 工具后挂一个新面板,断言它直接出现(不再需要手点「重新读取」)。
console.log('\n[panel] 打开即重读快照')
const storedTools = snapshot.tools
snapshot.tools = [...storedTools, { name: 'mcp__fresh__ping', description: 'Freshly registered MCP tool.', group: 'mcp', server: 'fresh', chars: 40, tokens: 20 }]
const panelRefresh = await mount('main')
const refreshedServers = [...panelRefresh.querySelectorAll('.cp-serverRow .cp-srv')].map((el) => el.textContent)
check('打开面板即重读快照（新出现的 MCP server 直接列出）', refreshedServers.includes('fresh'), refreshedServers.join('/'))
// store 是整页共享的:重读结果也会推给已经挂着的面板(chip 同理)。
check('重读结果经共享 store 同步到已挂载的面板', [...panel.querySelectorAll('.cp-serverRow .cp-srv')].map((el) => el.textContent).includes('fresh'))
snapshot.tools = storedTools

check('只拉取了快照接口', fetches.every((url) => url.startsWith('/session-context-config/api/')))

if (failures.length > 0) {
  console.error(`\n✖ ${failures.length} 项失败：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log('\n✔ 全部通过')
