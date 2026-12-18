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
import { DEFAULT_PROFILES, ENVIRONMENT_CONTEXT } from '../src/host/constants.ts'
import { FORMAT_ONLY_FILE_REFERENCES, WINDOWS_PATH_NOTE, withFormatOnlyFileReferences } from '../src/host/file-references.ts'
import { normalizeState } from '../src/host/state.ts'

/**
 * 装配结果里**实际会注入**的段。
 *
 * 段关闭与配套段隐藏走的是**撤回语义**:条目留在数组里、`text` 置空——宿主把「装配里没出现的段」
 * 读作「维持原状」,删掉不会撤回已经提交进 system 消息的正文;空文本才会提交
 * `The earlier instructions from X no longer apply.`。所以断言「某段被关掉」只能看正文是否为空,
 * 不能再数名字——名字一定还在。
 */
const injected = (assembly) => (assembly?.sections ?? []).filter((section) => String(section?.text ?? '').length > 0)

function fakeHost({ schemas = [], servers = [], schemasUnavailable = false } = {}) {
  const events = new Map()
  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: () => null }
      // 宿主的 MCP server 名单;不传 servers = 没有该服务(装配会退回按工具名反查 server)。
      if (name === 'mcpManager' && servers.length > 0) {
        return { list: () => servers.map((server) => ({ name: server })) }
      }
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
      // schemasUnavailable:模拟宿主没有 schemas() 查询面(抛 TypeError),区别于「可见工具为空」。
      schemas: () => {
        if (schemasUnavailable) throw new TypeError('ctx.tools.schemas is not a function')
        return schemas
      },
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
  assert.equal(migrated.version, 6)
  assert.deepEqual(migrated.assignments, {}, '旧状态只补空指派表,不改档位值')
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

test('v3 → v6:只做结构迁移,任何档位的值都不替换', () => {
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
  assert.equal(state.version, 6)
  assert.deepEqual(state.assignments, {})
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

test('装配过滤:关掉的段被撤回(条目保留、正文置空),人设/附加规则受保护,sccFullSections 旁路', async () => {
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
      // 协作组关闭 → team:policy 由配套段规则自动移除(宿主只按 Agent Teams 模式出正文,
      // 不看工具可见性,不裁段就会留下描述不存在工具的协作规则)。
      groups: { delegation: 'off' },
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
        { name: 'team:policy', text: 'team policy' },
      ],
      contexts: [{ name: 'working-directory:current', text: 'cwd' }],
    }
    const filtered = await hook.listener(assembly, { agent }, async () => assembly)
    // 撤回语义:所有条目都保留(删条目不会撤回已提交的段),被关掉的段只是正文置空。
    // deployment:persona-prefix 的 false 在归一化时被剪掉(人设走专用开关);
    // tool:read 因为 read 工具本身被隐藏而撤回,tool:write 仍保留;
    // mcp:demo 因为该 server 在档位里关闭而撤回,mcp:other(未配置=开启)保留;
    // team:policy 因为协作组关闭(四个 team_task_* 全隐藏)而撤回。
    assert.deepEqual(
      filtered.sections.map((section) => section.name),
      assembly.sections.map((section) => section.name),
      '段条目必须保留:宿主的语义是「省略 = 维持原状」,删条目撤不回已提交的段',
    )
    assert.deepEqual(injected(filtered).map((section) => section.name), [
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

test('撤回不碰退役条目:已退役条目的 text 是退役通知本身,不能被置空', async () => {
  // 宿主对已被 disposing 的注册会给出 { retire: true, text: 通知 }(例如插件卸载后
  // 「The earlier instructions from X no longer apply.」)。这一条是通知而不是正文:
  // 撤回逻辑把它一并置空,通知就丢了,模型会以为旧指令仍然生效。
  const { agent, events } = await applyWithProfile({ sections: { 'plugin:retired': false } })
  const hook = events.get('system-prompt/assemble')?.[0]
  const notice = 'The earlier instructions from plugin:retired no longer apply.'
  const assembly = {
    sections: [
      { name: 'plugin:retired', text: notice, retire: true },
      { name: 'harness:identity', text: 'identity' },
    ],
    contexts: [],
  }
  const filtered = await hook.listener(assembly, { agent }, async () => assembly)
  assert.equal(filtered.sections.find((section) => section.name === 'plugin:retired')?.text, notice)
})

test('Chat 档位：已知段与配套段的正文全部撤回，已知上下文全部关闭', async () => {
  const chat = DEFAULT_PROFILES.find((entry) => entry.id === 'chat')
  assert.ok(chat, '缺少 chat 预设')
  // 前缀成员(browser-use 的 stagehand_*)按可见工具名判定;这里给一个该族工具,
  // 让「other 组关闭 → 整族隐藏 → 引导段移除」这条链路走到(可见名单里一个都没有时同样移除,
  // 只有宿主查询面不可用、拿不到名单时才保守不裁,见「前缀成员」用例)。
  const { events, agent } = await applyWithProfile({ ...chat }, { schemas: [{ name: 'stagehand_click' }] })
  const hook = events.get('system-prompt/assemble')?.[0]
  assert.ok(hook, '没有注册 system-prompt/assemble 过滤器')
  // 已知段 + 配套段(tool: / mcp: / team:policy / plan:policy / plan:status / 资源服务器 / 子代理角色 / PTC / 浏览器 / Computer Use)。
  // 人设两段不在列表里:它们靠 agent 作用域空影子变空,不靠删除。
  const sectionNames = [
    'harness:identity', 'subagent-roles:catalog', 'context:file-reference',
    'ui:deliverable-file-references', 'harness:source', 'app:web-surface',
    'plan:policy', 'plan:status', 'tools:ptc-only', 'tools:sdk', 'team:policy',
    'browser-use:stagehand-native', 'computer-use:cua-driver-native', 'computer-use:dsh-cua', 'mcp-resource-servers',
    'tool:read', 'mcp:demo',
  ]
  const contextNames = [
    'working-directory:current', 'sandbox:policy', 'approval:policy', 'subagent:identity',
    'tool:subagent:depth', 'tool:subagent_fork:depth', 'session-context-config:environment',
    'harness:source', 'app:web-surface',
  ]
  const assembly = {
    sections: sectionNames.map((name) => ({ name, text: `${name} 正文` })),
    contexts: contextNames.map((name) => ({ name, text: `${name} 正文` })),
  }
  const filtered = await hook.listener(assembly, { agent }, async () => assembly)
  // 段走撤回语义:条目都还在(删条目撤不回已提交的段);除 PTC 引导段以外,一个非空正文都不剩 = 全关。
  // PTC 是唯一例外:它的成员 run_code 是宿主保留名、档位关不掉(见 effectiveState 的早退),
  // 工具还在请求里,讲它用法的段就必须保留。
  const kept = injected(filtered).map((section) => section.name)
  assert.deepEqual(kept.filter((name) => name !== 'tools:ptc-only' && name !== 'tools:sdk'), [], 'Chat 档位下不应剩下其它注入正文')
  assert.deepEqual(kept.filter((name) => name === 'tools:ptc-only' || name === 'tools:sdk').sort(), ['tools:ptc-only', 'tools:sdk'], 'PTC 引导段随保留名恒在')
  assert.equal(filtered.sections.length, assembly.sections.length, '段条目应保留(撤回语义),不是删除')
  // 上下文相反:快照整体 supersede,删掉即生效,所以这里是真的删。
  assert.deepEqual(filtered.contexts, [], 'Chat 档位下不应剩下任何已知上下文')
})

test('present 关闭时：交付物段保留但换成只讲链接格式的正文', async () => {
  const off = await applyWithProfile({ tools: { present: 'off' } })
  const offHook = off.events.get('system-prompt/assemble')?.[0]
  const hostText = 'Prefer showing the primary results within your final response alongside a brief explanation. Do not call present just to list edited source files. Use present to publish complete deliverables.'
  const assembly = {
    sections: [
      { name: 'ui:deliverable-file-references', text: hostText },
      { name: 'harness:identity', text: 'identity' },
    ],
    contexts: [],
  }
  const filtered = await offHook.listener(assembly, { agent: off.agent }, async () => assembly)
  const section = filtered.sections.find((entry) => entry.name === 'ui:deliverable-file-references')
  // 段保留(不是配套段),正文换成链接格式版:不再出现 present,但格式规则仍在。
  assert.ok(section, '该段应保留')
  assert.doesNotMatch(section.text, /present/i)
  assert.match(section.text, /link every mention of an existing file/)
  assert.match(section.text, /!\[Description\]/)
  // 子开关缺省开启:win32 上替换正文末尾带 Windows 路径说明,其它系统不带。
  assert.equal(section.text.endsWith(WINDOWS_PATH_NOTE), process.platform === 'win32', 'present 关闭分支应按子开关追加路径说明')

  // 对照组 1:present 开启且子开关关闭时正文原样透传。
  const on = await applyWithProfile({ tools: {}, windowsPathNote: false })
  const onHook = on.events.get('system-prompt/assemble')?.[0]
  const kept = await onHook.listener(assembly, { agent: on.agent }, async () => assembly)
  assert.equal(kept.sections.find((entry) => entry.name === 'ui:deliverable-file-references')?.text, hostText)

  // 对照组 1b:present 开启、子开关缺省(开启)时,仅在末尾追加路径说明,其余逐字不动。
  const onDefault = await applyWithProfile({ tools: {} })
  const onDefaultHook = onDefault.events.get('system-prompt/assemble')?.[0]
  const appended = await onDefaultHook.listener(assembly, { agent: onDefault.agent }, async () => assembly)
  assert.equal(
    appended.sections.find((entry) => entry.name === 'ui:deliverable-file-references')?.text,
    hostText + (process.platform === 'win32' ? WINDOWS_PATH_NOTE : ''),
  )

  // 对照组 2:宿主文案已改(首句对不上基线)时不替换——宁可多注入一句 present 指令,
  // 也不要拿过时的替换文本盖掉宿主新增的规则。
  const rewritten = {
    sections: [{ name: 'ui:deliverable-file-references', text: 'Rewritten host guidance: use present when useful.' }],
    contexts: [],
  }
  const untouched = await offHook.listener(rewritten, { agent: off.agent }, async () => rewritten)
  assert.equal(untouched.sections[0].text, rewritten.sections[0].text)
})

test('Windows 路径说明：仅 win32 追加，子开关关不追加，基线对不上不追加，不重复叠加', () => {
  // 示例带行号且行号在尖括号内：盘符前不得多前导斜杠，:20 也不能写在外面。
  assert.match(WINDOWS_PATH_NOTE, /\[file\.tsx\]\(<D:.*file\.tsx:20>\)/)
  const hostText = 'Prefer showing the primary results within your final response alongside a brief explanation. Do not call present just to list edited source files.'
  const assembly = (text) => ({ sections: [{ name: 'ui:deliverable-file-references', text }] })
  // win32 + 开:present 开分支在原文末尾追加一句,其余不动。
  assert.equal(
    withFormatOnlyFileReferences(assembly(hostText), false, { windowsPathNote: true, platform: 'win32' }).sections[0].text,
    hostText + WINDOWS_PATH_NOTE,
  )
  // 非 win32:原样返回(对象身份不变)。
  const darwin = assembly(hostText)
  assert.equal(withFormatOnlyFileReferences(darwin, false, { windowsPathNote: true, platform: 'darwin' }), darwin)
  // 子开关关:原样返回。
  const off = assembly(hostText)
  assert.equal(withFormatOnlyFileReferences(off, false, { windowsPathNote: false, platform: 'win32' }), off)
  // present 关分支:替换正文同样带上这句。
  assert.equal(
    withFormatOnlyFileReferences(assembly(hostText), true, { windowsPathNote: true, platform: 'win32' }).sections[0].text,
    FORMAT_ONLY_FILE_REFERENCES + WINDOWS_PATH_NOTE,
  )
  // 宿主改过文案(基线对不上):两个分支都不动。
  const changed = assembly('Rewritten host guidance.')
  assert.equal(withFormatOnlyFileReferences(changed, false, { windowsPathNote: true, platform: 'win32' }), changed)
  assert.equal(withFormatOnlyFileReferences(changed, true, { windowsPathNote: true, platform: 'win32' }), changed)
  // 重复调用不叠加。
  const once = withFormatOnlyFileReferences(assembly(hostText), false, { windowsPathNote: true, platform: 'win32' })
  const twice = withFormatOnlyFileReferences(once, false, { windowsPathNote: true, platform: 'win32' })
  assert.equal(twice.sections[0].text, hostText + WINDOWS_PATH_NOTE)
})

test('windowsPathNote 归一化：缺省开启，显式关闭保留', () => {
  assert.equal(normalizeState({ version: 4, profiles: [{ id: 'a' }] }).profiles[0].windowsPathNote, true)
  assert.equal(normalizeState({ version: 4, profiles: [{ id: 'a', windowsPathNote: false }] }).profiles[0].windowsPathNote, false)
  assert.equal(normalizeState({ version: 4, profiles: [{ id: 'a', windowsPathNote: true }] }).profiles[0].windowsPathNote, true)
})

test('裸 server 名段：旧状态残留的 sections 键不再生效，只跟 server 终态', async () => {
  // 内置连接器(linear / notion / tencent-docs)按 server 名注册段。它成为配套段之后,面板里
  // 已是只读行、没有入口改回去:旧状态里手动关过的 sections 键若继续生效,就会出现
  // 「只读行说会注入、装配却删掉」,而且用户无从恢复。
  const servers = ['linear']
  const assembly = {
    sections: [
      { name: 'linear', text: 'linear guidance' },
      { name: 'harness:identity', text: 'identity' },
    ],
    contexts: [],
  }
  const on = await applyWithProfile({ sections: { linear: false, 'harness:identity': false } }, { servers })
  const onHook = on.events.get('system-prompt/assemble')?.[0]
  const kept = await onHook.listener(assembly, { agent: on.agent }, async () => assembly)
  // server 开着:残留键被忽略、段保留;普通段的开关照常生效(撤回 = 正文置空)。
  assert.deepEqual(injected(kept).map((section) => section.name), ['linear'])

  // server 关闭:linear 段仍由配套段规则撤回,普通段照常保留。
  const off = await applyWithProfile({ sections: {}, servers: { linear: 'off' } }, { servers })
  const offHook = off.events.get('system-prompt/assemble')?.[0]
  const hidden = await offHook.listener(assembly, { agent: off.agent }, async () => assembly)
  assert.deepEqual(injected(hidden).map((section) => section.name), ['harness:identity'])
})

test('前缀成员：整族工具被隐藏时撤回引导段，工具名单拿不到时保守保留', async () => {
  const section = { name: 'browser-use:stagehand-native', text: 'stagehand guidance' }
  const assembly = { sections: [section], contexts: [] }
  const run = async (overrides, hostOptions) => {
    const { events, agent } = await applyWithProfile(overrides, hostOptions)
    const hook = events.get('system-prompt/assemble')?.[0]
    const filtered = await hook.listener(assembly, { agent }, async () => assembly)
    return injected(filtered).map((entry) => entry.name)
  }
  // 工具开着(在可见名单里、终态为开启)→ 保留。
  assert.deepEqual(await run({}, { schemas: [{ name: 'stagehand_click' }] }), ['browser-use:stagehand-native'])
  // 整族被隐藏:被隐藏的工具不进宿主的可见名单,而这段正文是静态常量、不会自己变空 →
  // 可见名单里一个 stagehand_* 都没有就必须撤回,否则就是「工具关了、正文还在」。
  assert.deepEqual(await run({ tools: { stagehand_click: 'off' } }, { schemas: [] }), [])
  // 宿主查询面不可用(拿不到名单):分不清「没装载」与「全隐藏」,保守保留。
  assert.deepEqual(await run({ tools: { stagehand_click: 'off' } }, { schemasUnavailable: true }), ['browser-use:stagehand-native'])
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
    tools: { restrict: () => () => {}, register: () => () => {}, schemas: () => [] },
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

test('工具引导强绑定工具组:terminal 隐藏时 pwsh/jobs 段自动撤回,read 保留', async () => {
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
  // terminal 组隐藏 → 两段撤回(正文置空),read 的引导段保留。撤回不是删除,条目仍在。
  assert.deepEqual(injected(filtered).map((section) => section.name), ['tool:read'])
  assert.deepEqual(filtered.sections.map((section) => section.name), ['tool:pwsh', 'tool:jobs', 'tool:read'])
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
