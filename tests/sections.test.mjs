/**
 * 系统段开关的回归:
 * - v2 状态迁移(prompt.mode -> prompt.override,新增 sections);v3 -> v4 只做结构迁移,不替换档位值。
 * - system-prompt/assemble 按 profile.sections 过滤;人设/附加规则受保护。
 * - sccFullSections 旁路返回完整段名单,供面板列目录。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { ENVIRONMENT_CONTEXT } from '../src/host/constants.ts'
import { normalizeState } from '../src/host/state.ts'

function fakeHost({ schemas = [] } = {}) {
  const events = new Map()
  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: () => null }
      return undefined
    },
    on(name, listener, options) {
      const hooks = events.get(name) ?? []
      const hook = { listener, options }
      if (options?.prepend) hooks.unshift(hook)
      else hooks.push(hook)
      events.set(name, hooks)
      return () => {
        const index = hooks.indexOf(hook)
        if (index >= 0) hooks.splice(index, 1)
      }
    },
    inject(_names, callback) {
      callback({ get: () => undefined, effect: () => () => {} })
    },
    effect(fn) {
      const dispose = fn()
      return typeof dispose === 'function' ? dispose : () => {}
    },
    tools: {
      register: () => () => {},
      schemas: () => schemas,
      definitions: () => [],
      view: () => ({ restrictableNames: [] }),
    },
    agents: { list: () => [], roots: () => [], turnBoundaryOf: () => ({ lastTurn: 0 }) },
    systemPrompt: {
      section: () => () => {},
      assemble: async () => ({ sections: [], contexts: [] }),
      refreshContext: (assembly) => assembly,
    },
  }
  return { ctx, events }
}

function fakeAgent() {
  const ctx = {
    on: () => () => {},
    tools: { restrict: () => () => {}, register: () => () => {} },
    systemPrompt: {
      section: () => () => {},
      context: () => () => {},
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  return { id: 's1', sessionId: 's1', session: { id: 's1', header: {} }, ctx }
}

test('v2 状态迁移:mode 映射 override,sections 默认空,inCompletePrompt 丢弃', () => {
  const migrated = normalizeState({
    version: 2,
    profiles: [
      { id: 'a', prompt: { mode: 'inherit', text: 'x' } },
      { id: 'b', prompt: { mode: 'replace', text: 'y' } },
      { id: 'c', prompt: { mode: 'complete', text: 'z' } },
    ],
    baseline: { contract: true, cardReceipt: true, untrustedFiles: true, inCompletePrompt: false },
  })
  const emptySlot = () => ({ enabled: true, override: false, text: '' })
  assert.deepEqual(migrated.profiles.map((profile) => profile.prompt), [
    { prefix: { enabled: true, override: false, text: 'x' }, suffix: emptySlot() },
    { prefix: { enabled: true, override: true, text: 'y' }, suffix: emptySlot() },
    { prefix: { enabled: true, override: true, text: 'z' }, suffix: emptySlot() },
  ])
  assert.deepEqual(migrated.profiles.map((profile) => profile.sections), [{}, {}, {}])
  assert.equal(migrated.version, 4)
  assert.equal(Object.hasOwn(migrated.baseline, 'inCompletePrompt'), false)
})

test('v3 状态只保留普通段的 sections=false;工具引导段、MCP 服务器段与人设槽位不进通配表', () => {
  const current = normalizeState({
    version: 3,
    profiles: [{
      id: 'a',
      sections: {
        'tool:read': false,
        'tool:write': true,
        'mcp:zcode-media': false,
        'deployment:persona-suffix': false,
        'harness:source': false,
        'harness:identity': 'off',
      },
    }],
  })
  // tool:* 与 mcp:<server> 强绑定来源状态,不接受单独配置;旧状态里的残留读入时剪掉。
  assert.deepEqual(current.profiles[0].sections, { 'harness:source': false })
})

test('v3 → v4:只做结构迁移,任何档位的值都不替换', () => {
  const state = normalizeState({
    version: 3,
    lastUsedId: 'custom-1',
    profiles: [
      { id: 'full', name: '我的完整', groups: { platform: 'off' }, prompt: { enabled: true, override: true, text: '我的前缀' } },
      { id: 'lean', name: '我的精简', groups: { goal: 'off' } },
      { id: 'minimal' },
      { id: 'chat', name: '我的聊天', groups: { files: 'off' } },
      { id: 'custom-1', name: 'Chat' },
    ],
    sessions: { s1: 'custom-1' },
    baseline: { contract: false },
  })
  assert.equal(state.version, 4)
  assert.deepEqual(state.profiles.map((profile) => profile.id), ['full', 'lean', 'minimal', 'chat', 'custom-1'])
  // 迁移只做字段/版本结构转换:名称、组、提示词都保持用户原值。
  assert.equal(state.profiles[0].name, '我的完整')
  assert.deepEqual(state.profiles[0].groups, { platform: 'off' })
  assert.deepEqual(state.profiles[0].prompt.prefix, { enabled: true, override: true, text: '我的前缀' })
  assert.deepEqual(state.profiles[1].groups, { goal: 'off' })
  assert.deepEqual(state.profiles[2].groups, {})
  assert.equal(state.profiles[2].prompt.prefix.override, false)
  assert.deepEqual(state.profiles[3].groups, { files: 'off' })
  assert.equal(state.profiles[3].name, '我的聊天')
  // 不凭空新增内置模板;chat 也不被同名默认预设顶掉。
  assert.equal(state.profiles.some((profile) => ['pi', 'lite', 'zen'].includes(profile.id)), false)
  assert.equal(state.sessions.s1, 'custom-1')
})

test('人设槽位:旧扁平 prompt 迁到 prefix,suffix 默认沿用', () => {
  const emptySlot = () => ({ enabled: true, override: false, text: '' })
  const state = normalizeState({
    version: 3,
    profiles: [
      { id: 'a' },
      { id: 'b', prompt: { enabled: false, override: true, text: 'x' } },
      { id: 'c', prompt: { prefix: { enabled: true, override: true, text: 'p' }, suffix: { enabled: false, override: false, text: 's' } } },
    ],
  })
  assert.deepEqual(state.profiles.map((profile) => profile.prompt), [
    { prefix: emptySlot(), suffix: emptySlot() },
    { prefix: { enabled: false, override: true, text: 'x' }, suffix: emptySlot() },
    { prefix: { enabled: true, override: true, text: 'p' }, suffix: { enabled: false, override: false, text: 's' } },
  ])
})

test('装配过滤:关掉的段被移除,人设/附加规则受保护,sccFullSections 旁路', async () => {
  const home = mkdtempSync(join(tmpdir(), 'scc-sections-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 3,
    lastUsedId: 'chat',
    profiles: [{
      id: 'chat',
      name: 'Chat',
      description: '',
      prompt: {
        prefix: { enabled: true, override: false, text: '' },
        suffix: { enabled: true, override: false, text: '' },
      },
      contexts: {},
      sections: {
        'harness:identity': false,
        'deployment:persona-prefix': false,
        'session-context-config:contract': false,
        // 旧状态里手动关过的 MCP 服务器段:读入即剪掉,是否注入只看 server 状态。
        'mcp:demo': false,
      },
      channels: {},
      groups: {},
      // demo server 被隐藏 → 它的指令段自动移除;other server 未配置 → 段保留。
      servers: { demo: 'off' },
      // 工具引导不单独配置:read 工具隐藏后 tool:read 由 hiddenToolGuide 自动移除。
      tools: { read: 'off' },
      summaries: {},
    }],
    sessions: { s1: 'chat' },
    baseline: { contract: true, cardReceipt: true, untrustedFiles: true },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, events } = fakeHost()
    apply(ctx)
    const agent = fakeAgent()
    ctx.agents.roots = () => [agent]
    const created = events.get('agent/created')?.[0]?.listener
    assert.equal(typeof created, 'function')
    await created({ agent })

    const hook = events.get('system-prompt/assemble')?.[0]
    assert.ok(hook, '没有注册 system-prompt/assemble 过滤器')
    // assemble 走 scopeTarget 按 agent scope 过滤派发,不带 global:true 的话真机上
    // 监听器根本收不到事件(单测直接调 listener,只能靠这条断言守住)。
    assert.equal(hook.options?.global, true, 'assemble 过滤器必须带 global:true')
    const assembly = {
      sections: [
        { name: 'harness:identity', text: 'identity' },
        { name: 'deployment:persona-prefix', text: 'persona' },
        { name: 'session-context-config:contract', text: 'contract' },
        { name: 'tool:read', text: 'read' },
        { name: 'tool:write', text: 'write' },
        { name: 'mcp:demo', text: 'demo instructions' },
        { name: 'mcp:other', text: 'other instructions' },
      ],
      contexts: [{ name: 'working-directory:current', text: 'cwd' }],
    }
    const filtered = await hook.listener(assembly, { agent }, async () => assembly)
    // deployment:persona-prefix 的 false 在归一化时被剪掉(人设走专用开关);
    // tool:read 因为 read 工具本身被隐藏而自动移除,tool:write 仍保留;
    // mcp:demo 因为该 server 在档位里关闭而移除,mcp:other(未配置=开启)保留。
    assert.deepEqual(filtered.sections.map((section) => section.name), [
      'deployment:persona-prefix',
      'session-context-config:contract',
      'tool:write',
      'mcp:other',
    ])
    assert.deepEqual(filtered.contexts, assembly.contexts)

    const full = await hook.listener(assembly, { agent, sccFullSections: true }, async () => assembly)
    assert.deepEqual(full.sections.map((section) => section.name), assembly.sections.map((section) => section.name))
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
})

/**
 * 记录 agent 作用域注册了哪些 systemPrompt.section / context。
 *
 * `context()` 照抄宿主的同名注册行为:同一作用域里第二次注册同名上下文直接抛错
 * (`prompt context "…" is already registered in this scope`)。不照抄这条,「关掉本插件的
 * 上下文时又注册一份同名影子」这种必然报错的路径在单测里永远看不见。
 */
function recordingAgent() {
  const sections = []
  const contexts = []
  /** 每次 context() 尝试注册的名字(含被宿主拒掉的那次),用于断言「没有多注册一次」。 */
  const contextNames = []
  const registeredContexts = new Set()
  const ctx = {
    on: () => () => {},
    tools: { restrict: () => () => {}, register: () => () => {} },
    systemPrompt: {
      section(section) {
        sections.push(section)
        return () => {}
      },
      context(context) {
        contextNames.push(context.name)
        if (registeredContexts.has(context.name)) {
          throw new Error(`prompt context "${context.name}" is already registered in this scope`)
        }
        registeredContexts.add(context.name)
        contexts.push(context)
        return () => {}
      },
      getSectionOrder: (name) => ({ DEPLOYMENT_PERSONA_PREFIX: 0, DEPLOYMENT_PERSONA_SUFFIX: 10200 })[name] ?? 0,
      getContextOrder: (name) => ({ SUBAGENT_DELEGATION: 120 })[name] ?? 0,
    },
  }
  return { agent: { id: 's1', sessionId: 's1', session: { id: 's1', header: {} }, ctx }, sections, contexts, contextNames }
}

async function applyWithProfile(overrides, hostOptions) {
  const home = mkdtempSync(join(tmpdir(), 'scc-persona-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 3,
    lastUsedId: 'chat',
    profiles: [{
      id: 'chat',
      name: 'Chat',
      description: '',
      prompt: {
        prefix: { enabled: true, override: false, text: '' },
        suffix: { enabled: true, override: false, text: '' },
      },
      contexts: {},
      sections: {},
      channels: {},
      groups: {},
      servers: {},
      tools: {},
      summaries: {},
      ...overrides,
    }],
    sessions: { s1: 'chat' },
    baseline: { contract: true, cardReceipt: true, untrustedFiles: true },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, events } = fakeHost(hostOptions)
    apply(ctx)
    const recorded = recordingAgent()
    ctx.agents.roots = () => [recorded.agent]
    const created = events.get('agent/created')?.[0]?.listener
    await created({ agent: recorded.agent })
    return { ...recorded, events }
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
}

async function applyWithPrompt(prompt, hostOptions) {
  const { sections } = await applyWithProfile({ prompt }, hostOptions)
  return sections.filter((section) => section.name.startsWith('deployment:persona'))
}

async function applyWithContexts(contexts) {
  return applyWithProfile({ contexts })
}

const slot = (patch = {}) => ({ enabled: true, override: false, text: '', ...patch })

test('关闭前置槽位:只注册前置空影子,后缘不动', async () => {
  const sections = await applyWithPrompt({ prefix: slot({ enabled: false, override: true, text: 'x' }), suffix: slot() })
  assert.deepEqual(sections.map((section) => [section.name, section.text]), [
    ['deployment:persona-prefix', ''],
  ])
})

test('覆盖前置:只换前置文本', async () => {
  const sections = await applyWithPrompt({ prefix: slot({ override: true, text: '你是大肥鱼.' }), suffix: slot() })
  assert.deepEqual(sections.map((section) => [section.name, section.text]), [
    ['deployment:persona-prefix', '你是大肥鱼.'],
  ])
})

test('覆盖后缘:只换后缘文本,前置沿用部署', async () => {
  const sections = await applyWithPrompt({ prefix: slot(), suffix: slot({ override: true, text: '结尾叮嘱' }) })
  assert.deepEqual(sections.map((section) => [section.name, section.text]), [
    ['deployment:persona-suffix', '结尾叮嘱'],
  ])
})

test('两个槽位独立:前置覆盖 + 后缘关闭', async () => {
  const sections = await applyWithPrompt({ prefix: slot({ override: true, text: 'A' }), suffix: slot({ enabled: false }) })
  assert.deepEqual(sections.map((section) => [section.name, section.text]), [
    ['deployment:persona-prefix', 'A'],
    ['deployment:persona-suffix', ''],
  ])
})

test('都开启且不覆盖:不注册任何影子,沿用部署配置', async () => {
  const sections = await applyWithPrompt({ prefix: slot(), suffix: slot() })
  assert.deepEqual(sections, [])
})

test('覆盖文本的占位符按当前模型与 shell 展开;未知名字/取不到值时原样保留', async () => {
  const sections = await applyWithPrompt({
    prefix: slot({ override: true, text: 'Run {{shell}}; powered by {{model}} via {{provider}}. {{unknown}}' }),
    suffix: slot(),
  }, { schemas: [{ name: 'pwsh' }, { name: 'read' }] })
  const [prefix] = sections
  // 有占位符才注册成每次装配求值的函数(宿主按 step 的模型选择调用它)。
  assert.equal(typeof prefix.text, 'function')
  // 覆盖段整体仍按字面文本注册:宿主的严格插值不参与,写错的花括号不会让装配失败。
  assert.equal(prefix.interpolate, false)
  assert.equal(
    prefix.text({ modelSelection: { provider: 'magpie', model: 'deepseek-v4.1-flash' }, agent: { options: {} } }),
    'Run pwsh; powered by deepseek-v4.1-flash via magpie. {{unknown}}',
  )
  // 面板的干跑装配没有 modelSelection,回落 agent 的初始路由(与宿主变量同一套回落)。
  assert.equal(
    prefix.text({ agent: { options: { provider: 'p', model: 'm' } } }),
    'Run pwsh; powered by m via p. {{unknown}}',
  )
  // 没有 agent 时宿主的 schemas() 走 unscoped 视图(面板干跑装配就是这条路):
  // shell 照常按全局工具表判定,模型/路由取不到才原样留着。
  assert.equal(prefix.text({}), 'Run pwsh; powered by {{model}} via {{provider}}. {{unknown}}')
})

test('{{shell}} 跟随会话的 shell 工具:bash 环境取 bash,没有 shell 工具时原样保留', async () => {
  const bash = await applyWithPrompt(
    { prefix: slot({ override: true, text: 'Use {{shell}}.' }), suffix: slot() },
    { schemas: [{ name: 'bash' }] },
  )
  assert.equal(bash[0].text({ agent: { options: {} } }), 'Use bash.')
  assert.equal(bash[0].text({}), 'Use bash.')

  const none = await applyWithPrompt(
    { prefix: slot({ override: true, text: 'Use {{shell}}.' }), suffix: slot() },
    { schemas: [{ name: 'read' }] },
  )
  assert.equal(none[0].text({ agent: { options: {} } }), 'Use {{shell}}.')
  assert.equal(none[0].text({}), 'Use {{shell}}.')
})

test('工具引导强绑定工具组:terminal 隐藏时 pwsh/jobs 段自动移除,read 保留', async () => {
  const { agent, events } = await applyWithProfile({ groups: { terminal: 'off' } })
  const hook = events.get('system-prompt/assemble')?.[0]
  assert.ok(hook, '没有注册 system-prompt/assemble 过滤器')
  const assembly = {
    sections: [
      { name: 'tool:pwsh', text: 'pwsh guidance' },
      { name: 'tool:jobs', text: 'jobs guidance' },
      { name: 'tool:read', text: 'read guidance' },
    ],
    contexts: [],
  }
  const filtered = await hook.listener(assembly, { agent }, async () => assembly)
  assert.deepEqual(filtered.sections.map((section) => section.name), ['tool:read'])
})

test('关闭根代理身份上下文:注册同名空影子,order 取 SUBAGENT_DELEGATION', async () => {
  const { contexts } = await applyWithContexts({ 'subagent:identity': false })
  // 名字必须与宿主 tool-subagent-control 注册的一致;空影子遮住 required 标志,
  // 外层 assemble 过滤器再按名字删,refreshContext 就不会把它补回来。
  // 环境事实是本插件自己的上下文,也在同一 agent 作用域注册,这里只看目标项。
  assert.deepEqual(contexts.filter((context) => context.name === 'subagent:identity').map((context) => [context.name, context.text, context.order]), [
    ['subagent:identity', '', 120],
  ])
})

test('关闭本插件自己的环境事实上下文:不注册同名空影子(同作用域必撞名)', async () => {
  const { contextNames, contexts } = await applyWithContexts({ [ENVIRONMENT_CONTEXT]: false })
  // 环境事实由 environment.applyEnvironment 注册在同一个 agent 作用域。再为它注册一份
  // 同名空影子会被宿主直接拒(prompt context "…" is already registered in this scope),
  // 而关掉它的效果本来就由最外层 assemble 过滤器按名字删——不需要影子。
  assert.deepEqual(contextNames.filter((name) => name === ENVIRONMENT_CONTEXT), [ENVIRONMENT_CONTEXT])
  assert.equal(contexts.filter((context) => context.name === ENVIRONMENT_CONTEXT).length, 1)
})
