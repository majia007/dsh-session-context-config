/**
 * 「哪些会话套档位、套哪个」的回归。
 *
 * - 空白新会话:按 lastUsedId 套用并记录;
 * - side 会话(宿主 fork 时在会话头写 `parentSession`):直接按会话头找到源会话、继承它的
 *   档位,不扫活会话也不回读日志(零 I/O),也不依赖日志可读性;源会话没有档位记录时记
 *   「不处理」,**不回落指纹**(会话头是权威身份);
 * - 普通 fork(只有 isSeeded、会话头不写 parentSession):按**继承前缀**的日志指纹找回
 *   来源会话,继承它的档位——先扫活会话(零 I/O),再按最新优先回读有限条已结束会话的日志;
 * - 不是 fork、或来源已不可读:显式记成「不处理」,绝不回落 lastUsedId(那会让 chip
 *   显示一个根本没生效的档位,实测 fork 后「完整」写着却一条延迟占位都没有)。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { workspaceKey } from '../src/host/state.ts'
import { assertHostOutputSchema } from './host-schema.mjs'

/**
 * 等条件成立再断言:persistSoon 的 400ms 防抖在负载下可能远超固定 sleep
 * (实测连续两次 build 之后跑测试,固定 600ms 等待出现过一次抖动失败)。
 * 轮询到条件成立为止,超过截止时间抛错让用例失败。
 */
async function waitFor(check, ms = 4000) {
  const deadline = Date.now() + ms
  for (;;) {
    if (check()) return
    if (Date.now() > deadline) throw new Error('waitFor 超时:条件在截止时间内未成立')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
}

/** 一段三事件的继承前缀:fork 认亲按 seq|type|time 逐条比对。 */
const SOURCE_EVENTS = [
  { seq: 0, type: 'permission/preset', time: 1000 },
  { seq: 1, type: 'turn/start', time: 2000 },
  { seq: 2, type: 'user/message', time: 3000 },
]
const OWN_EVENTS = [{ seq: 3, type: 'turn/start', time: 5000 }]

/** 一份「够大」的工具定义:占位要省得过【延迟】标记成本,运行时才会真的延迟(见 worthDeferring)。 */
function tool(name) {
  return {
    name,
    description: `${name} 的完整描述第一句，说清它做什么。第二句是边界与路由提示，延迟占位里看不到。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { [name]: { type: 'string', description: '参数说明会被占位剥掉，占位因此真的更小。' } },
    },
  }
}

/** 假宿主:工具表 + 事件表;definitions() 把 agent 作用域的影子叠回去(同真机 view())。 */
function fakeHost() {
  const events = new Map()
  const rootRegistrations = []
  const state = { definitions: [], shadows: [], sessionQuery: undefined }
  const host = {
    state,
    rootRegistrations,
    events,
    ctx: {
      get(name) {
        if (name === 'sessions') return { get: () => null }
        if (name === 'sessionQuery') return state.sessionQuery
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
        register(definition) {
          assertHostOutputSchema(definition.output?.schema, definition.name ?? 'tool')
          rootRegistrations.push(definition)
          return () => {}
        },
        schemas: () => [],
        definitions: () => {
          const merged = new Map(state.definitions.map((definition) => [definition.name, definition]))
          for (const record of state.shadows) merged.set(record.definition.name, record.definition)
          return [...merged.values()]
        },
        view: () => ({ restrictableNames: state.definitions.map((definition) => definition.name) }),
      },
      agents: {
        list: () => [],
        roots: () => [],
        turnBoundaryOf: () => ({ lastTurn: 0 }),
      },
      systemPrompt: {
        section: () => () => {},
        assemble: async () => ({ sections: [], contexts: [] }),
        refreshContext: (assembly) => assembly,
      },
    },
  }
  return host
}

/**
 * 假 agent:注册进宿主共享的 shadows(模拟本作用域影子),同时留档供断言。
 * events/inheritedEventCount/header 是 fork 认亲要读的会话面;reader 选读事件的公开方法
 * (真机两者都有,这里覆盖 eventAt 主路径、snapshotEvents 回退路径,以及 reader: 'none'
 * 两个接口都不给——用来钉住「会话头带 parentSession 时不依赖日志可读性」)。
 * reads 记两个读接口的调用次数:带 parentSession 的快路径必须一次都不碰。
 */
function fakeAgent(sessionId, host, options = {}) {
  const registerCalls = []
  const restrictCalls = []
  const live = host.state.shadows
  const events = options.events ?? []
  const ctx = {
    on() {
      return () => {}
    },
    tools: {
      register(definition) {
        assertHostOutputSchema(definition.output?.schema, definition.name ?? 'tool')
        registerCalls.push(definition)
        const record = { definition, disposed: false }
        live.push(record)
        return () => {
          record.disposed = true
          const index = live.indexOf(record)
          if (index >= 0) live.splice(index, 1)
        }
      },
      restrict(filter) {
        const record = { filter, disposed: false }
        restrictCalls.push(record)
        return () => {
          record.disposed = true
        }
      },
    },
    systemPrompt: {
      section: () => () => {},
      context: () => () => {},
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  const reads = { eventAt: 0, snapshotEvents: 0 }
  const session = {
    id: sessionId,
    header: options.header ?? {},
    deriveMessages: () => [],
    ...(options.reader === 'none'
      ? {}
      : options.reader === 'snapshot'
        ? { snapshotEvents: () => { reads.snapshotEvents += 1; return events } }
        : { eventAt: (index) => { reads.eventAt += 1; return events[index] } }),
    ...(options.inheritedEventCount === undefined ? {} : { inheritedEventCount: options.inheritedEventCount }),
  }
  return {
    agent: { id: sessionId, sessionId, session, ctx },
    reads,
    registerCalls,
    live,
    restrictCalls,
  }
}

function profile(id, groups) {
  return {
    id,
    name: id,
    description: '',
    prompt: { override: true, text: '' },
    contexts: {},
    sections: {},
    channels: {},
    groups,
    servers: {},
    tools: {},
    summaries: {},
  }
}

/** 在临时 DSH_HOME 里放一份状态文件;回调拿到 home 以便读回落盘结果。 */
function withHome(config, run) {
  const home = mkdtempSync(join(tmpdir(), 'scc-decision-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 3,
    lastUsedId: config.lastUsedId,
    lastUsedByWorkspace: config.lastUsedByWorkspace ?? {},
    profiles: config.profiles,
    sessions: config.sessions ?? {},
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  return Promise.resolve()
    .then(() => run(home))
    .finally(() => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
}

function recordedSessions(home) {
  return JSON.parse(readFileSync(join(home, 'session-context-config.json'), 'utf8')).sessions ?? {}
}

function listenerOf(host) {
  const created = host.events.get('agent/created')?.[0]?.listener
  assert.equal(typeof created, 'function')
  return created
}

/** fork 子会话:带 isSeeded 头、继承前缀长度与「前缀 + 自己的事件」的日志;options 可覆盖。 */
function forkAgent(sessionId, host, options = {}) {
  return fakeAgent(sessionId, host, {
    header: { isSeeded: true, createdAt: 9000 },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
    ...options,
  })
}

/**
 * side 会话:宿主的 fork() 在 `origin === 'side'` 时把来源写进新会话的会话头
 * (`origin: 'side'` + `parentSession: <源会话 id>`),所以它不必按日志指纹猜来源。
 */
function sideAgent(sessionId, host, parentId, options = {}) {
  return fakeAgent(sessionId, host, {
    header: { isSeeded: true, createdAt: 9000, origin: 'side', parentSession: parentId },
    inheritedEventCount: SOURCE_EVENTS.length,
    events: [...SOURCE_EVENTS, ...OWN_EVENTS],
    ...options,
  })
}

const FULL = () => [profile('full', { devtools: 'defer' })]

test('拿不到会话工作区时按 lastUsedId 兜底套用并记录', async () => {
  await withHome({ lastUsedId: 'full', profiles: FULL() }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const child = fakeAgent('s-new', host)
    host.ctx.agents.list = () => [child.agent]
    await listenerOf(host)({ agent: child.agent })

    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    assert.match(child.registerCalls[0].description, /^【延迟】/)
    await waitFor(() => recordedSessions(home)['s-new'] === 'full')
  })
})

test('空白新会话按会话 cwd 取工作区档位,不回落其它工作区的 lastUsedId', async () => {
  const zenCwd = 'D:/work/zen'
  const otherCwd = 'D:/work/other'
  await withHome({
    lastUsedId: 'chat',
    lastUsedByWorkspace: { [workspaceKey(zenCwd)]: 'full' },
    profiles: [profile('chat', {}), profile('full', { devtools: 'defer' })],
  }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const zen = fakeAgent('s-zen', host, { header: { cwd: zenCwd } })
    const other = fakeAgent('s-other', host, { header: { cwd: otherCwd } })
    host.ctx.agents.list = () => [zen.agent, other.agent]
    await listenerOf(host)({ agent: zen.agent })
    await listenerOf(host)({ agent: other.agent })

    // zen 有工作区记录 full(devtools 延迟):会给它注册延迟占位。
    assert.deepEqual(zen.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    // other 没有记录:按「不处理」,不沿用 lastUsedId 的 chat——否则就从 zen 带过来了。
    assert.equal(other.registerCalls.length, 0)
    await waitFor(() => recordedSessions(home)['s-zen'] === 'full')
    await waitFor(() => recordedSessions(home)['s-other'] === 'none')
  })
})

test('fork:从活着的来源会话继承档位(eventAt 主路径)', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-live': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    // 真机两个读接口都在;这里只给 eventAt,覆盖主路径。
    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS, reader: 'eventAt' })
    const child = forkAgent('s-fork', host, { reader: 'eventAt' })
    host.ctx.agents.list = () => [source.agent, child.agent]
    // fork 带继承的轮次:不是空白会话。
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    // 继承的是来源的 full(devtools 延迟),不是 lastUsedId 的 lean。
    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    assert.equal(source.registerCalls.length, 0, '来源会话不该被这次决策动到')
    await waitFor(() => recordedSessions(home)['s-fork'] === 'full')
  })
})

test('fork:继承前缀太短时不做认亲(避免同毫秒建的无关会话撞指纹)', async () => {
  await withHome({ lastUsedId: 'full', profiles: FULL(), sessions: { 'src-live': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    // 前缀只有 2 个事件(低于 MIN_INHERITED_EVENTS),即使逐条能对上也不认。
    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    const child = forkAgent('s-fork', host, { inheritedEventCount: 2 })
    host.ctx.agents.list = () => [source.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.equal(child.registerCalls.length, 0, '短前缀不该被当成来源证据')
    await waitFor(() => recordedSessions(home)['s-fork'] === 'none')
  })
})

test('fork:来源记的档位已被删掉时按「不处理」,不记幽灵档位', async () => {
  await withHome({ lastUsedId: 'full', profiles: FULL(), sessions: { 'src-live': 'ghost' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    const child = forkAgent('s-fork', host)
    host.ctx.agents.list = () => [source.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.equal(child.registerCalls.length, 0)
    await waitFor(() => recordedSessions(home)['s-fork'] === 'none')
  })
})

test('fork:活会话不命中时回读已结束来源的日志并继承', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-cold': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)
    const reads = []
    host.state.sessionQuery = {
      listSessions: async () => [
        { header: { id: 's-fork', createdAt: 9000 } },
        { header: { id: 'src-cold', createdAt: 100 } },
      ],
      readSession: async (id) => {
        reads.push(id)
        return id === 'src-cold' ? { session: { id: 'src-cold', createdAt: 100 }, events: SOURCE_EVENTS } : null
      },
    }

    const child = forkAgent('s-fork', host)
    host.ctx.agents.list = () => [child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.deepEqual(reads, ['src-cold'], '只该回读记录里的候选来源')
    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    await waitFor(() => recordedSessions(home)['s-fork'] === 'full')
  })
})

test('fork:来源自己被记为「不处理」时,fork 也不处理', async () => {
  await withHome({ lastUsedId: 'full', profiles: FULL(), sessions: { 'src-none': 'none' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const source = fakeAgent('src-none', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    const child = forkAgent('s-fork', host)
    host.ctx.agents.list = () => [source.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.equal(child.registerCalls.length, 0)
    await waitFor(() => recordedSessions(home)['s-fork'] === 'none')
  })
})

test('fork:认不出来源(或来源无记录)时显式记「不处理」,不回落 lastUsedId', async () => {
  await withHome({ lastUsedId: 'full', profiles: FULL() }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const child = forkAgent('s-fork', host)
    host.ctx.agents.list = () => [child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.equal(child.registerCalls.length, 0, '未套档位就不该注册延迟占位')
    assert.equal(child.restrictCalls.length, 0)
    await waitFor(() => recordedSessions(home)['s-fork'] === 'none')
  })
})

test('side 会话按会话头 parentSession 直接继承,不扫活会话也不读日志', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-live': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    const child = sideAgent('s-side', host, 'src-live')
    let listCalls = 0
    host.ctx.agents.list = () => {
      listCalls += 1
      return [source.agent, child.agent]
    }
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    // 继承的是来源的 full(devtools 延迟),不是 lastUsedId 的 lean。
    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    assert.equal(listCalls, 0, '会话头写着来源时不该扫活会话')
    const logReads = child.reads.eventAt + child.reads.snapshotEvents
      + source.reads.eventAt + source.reads.snapshotEvents
    assert.equal(logReads, 0, '会话头写着来源时不该读任何日志(零 I/O 快路径)')
    await waitFor(() => recordedSessions(home)['s-side'] === 'full')
  })
})

test('side 会话的认亲不依赖日志可读性:eventAt 与 snapshotEvents 都没有也能继承', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-live': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    // 宿主哪天把两个 deprecated 读接口移掉:parentSession 快路径照样认亲。
    const child = sideAgent('s-side', host, 'src-live', { reader: 'none' })
    host.ctx.agents.list = () => [source.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    await waitFor(() => recordedSessions(home)['s-side'] === 'full')
  })
})

test('parentSession 指向的会话没记录时记「不处理」,指纹能命中的干扰会话也不许继承', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-decoy': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    // 干扰会话:活着、有档位记录、日志前缀与子会话逐条相同——指纹路径会把它认成来源。
    const decoy = fakeAgent('src-decoy', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    // 会话头写的来源是另一条会话,本插件没有它的档位记录。
    const child = sideAgent('s-side', host, 'src-gone')
    host.ctx.agents.list = () => [decoy.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.equal(child.registerCalls.length, 0, '会话头是权威身份:来源没记录就按不处理,不能按指纹认成干扰会话')
    assert.equal(decoy.registerCalls.length, 0, '干扰会话不该被这次决策动到')
    await waitFor(() => recordedSessions(home)['s-side'] === 'none')
  })
})

test('没有 parentSession 的普通 fork 仍走指纹路径,且确实读日志', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-live': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    const child = forkAgent('s-fork', host)
    host.ctx.agents.list = () => [source.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })
    await listenerOf(host)({ agent: child.agent })

    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    assert.ok(child.reads.eventAt > 0, '没有 parentSession 时只能按指纹认亲,必然要读日志')
    await waitFor(() => recordedSessions(home)['s-fork'] === 'full')
  })
})

test('parentSession 指回自己时按「没有来源」处理:留诊断并回落指纹', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 'src-live': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const source = fakeAgent('src-live', host, { header: { createdAt: 500 }, events: SOURCE_EVENTS })
    const child = forkAgent('s-fork', host, {
      header: { isSeeded: true, createdAt: 9000, origin: 'side', parentSession: 's-fork' },
    })
    host.ctx.agents.list = () => [source.agent, child.agent]
    host.ctx.agents.turnBoundaryOf = () => ({ lastTurn: 3 })

    const warnings = []
    const originalWarn = console.warn
    console.warn = (...args) => { warnings.push(args.map((value) => String(value)).join(' ')) }
    try {
      await listenerOf(host)({ agent: child.agent })
    } finally {
      console.warn = originalWarn
    }

    assert.ok(
      warnings.some((line) => line.includes('fork:parent-session')),
      'parentSession 指回自己属异常构造,应留一条诊断',
    )
    assert.deepEqual(
      child.registerCalls.map((definition) => definition.name),
      ['plugin_manager'],
      '按没有 parentSession 处理,指纹兜底照旧生效',
    )
    await waitFor(() => recordedSessions(home)['s-fork'] === 'full')
  })
})

test('子代理不套档位、也不写会话记录', async () => {
  await withHome({ lastUsedId: 'full', profiles: FULL() }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const child = fakeAgent('s-sub', host, { header: { origin: 'subagent', parentSession: 's-x' } })
    host.ctx.agents.list = () => [child.agent]
    await listenerOf(host)({ agent: child.agent })

    assert.equal(child.registerCalls.length, 0)
    await waitFor(() => !('s-sub' in recordedSessions(home)))
  })
})

test('已记录的会话重开时按记录套用,不改写记录', async () => {
  await withHome({ lastUsedId: 'lean', profiles: FULL(), sessions: { 's-4': 'full' } }, async (home) => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const child = fakeAgent('s-4', host)
    host.ctx.agents.list = () => [child.agent]
    await listenerOf(host)({ agent: child.agent })

    assert.deepEqual(child.registerCalls.map((definition) => definition.name), ['plugin_manager'])
    await waitFor(() => recordedSessions(home)['s-4'] === 'full')
  })
})
