/**
 * 宿主视图拦截(0.3.0 `ctx.tools.setHosts`)与 tool-exec-host 降级的回归。
 *
 * 假宿主照抄 checkout `packages/core/tools/src/index.ts` 的三条关键语义:
 * - 同一作用域的 own 注册与 include 同名不同定义 → 注册/include 当场抛 ToolCompositionError;
 * - `restrict` 只过滤继承层,本作用域 own 注册与 include 仍可见(own 直接覆盖);
 * - `getAll/get` 走最近作用域的 host registry;host 的 `include(roots)` 收到基础根视图。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { hiddenCompanionSection } from '../src/host/tools.ts'
import { effective } from '../src/client/state/resolve.ts'
import { officialDefinition } from './fixtures/ask-tool.mjs'

const tick = (ms = 360) => new Promise((resolve) => setTimeout(resolve, ms))

function tool(name, extra = {}) {
  return {
    name,
    description: `${name} 的完整描述第一句，说清它做什么。第二句是边界与路由提示，延迟占位里看不到。`,
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: { [name]: { type: 'string', description: '参数说明会被占位剥掉，占位因此真的更小。' } },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value) }] },
    isConcurrencySafe: () => false,
    execute: async (args) => `${name}:${String(args?.[name] ?? '')}`,
    ...extra,
  }
}

function compositionError(name) {
  return Object.assign(new Error(`tool "${name}" has several definitions in the scope that decides it`), { name: 'ToolCompositionError' })
}

function fakeHost(services = {}) {
  const events = new Map()
  const state = {
    global: [],
    rootRegistrations: [],
    hosts: new Map(),
    agents: new Map(),
  }
  const emit = () => {
    for (const hook of events.get('tools/change') ?? []) hook.listener()
  }
  const ensure = (agent) => {
    let entry = state.agents.get(agent)
    if (!entry) {
      entry = { own: new Map(), includes: [], restrictions: [], host: null }
      state.agents.set(agent, entry)
    }
    return entry
  }
  const baseGetAll = (scope) => {
    if (scope === undefined || scope === null) return [...state.global]
    const entry = ensure(scope)
    const denied = new Set(entry.restrictions.filter((record) => !record.disposed).flatMap((record) => [...record.filter.deny]))
    const merged = new Map()
    for (const definition of state.global) {
      if (!denied.has(definition.name)) merged.set(definition.name, definition)
    }
    // own 层的 includes 与注册都绕过 restrict(宿主 visible():own.candidates 直接覆盖)。
    for (const inclusion of entry.includes) {
      if (inclusion.disposed) continue
      for (const definition of inclusion.source.getAll(scope)) merged.set(definition.name, definition)
    }
    for (const definition of entry.own.values()) merged.set(definition.name, definition)
    return [...merged.values()]
  }
  const baseGet = (name, scope) => baseGetAll(scope).find((definition) => definition.name === name)
  const installHost = (key, registry, viewing) => {
    if (state.hosts.has(key)) throw new Error('Only one tool host registry may be set in each scope')
    const roots = {
      get: (name, viewer) => baseGet(name, viewer),
      getAll: (viewer) => baseGetAll(viewer),
    }
    const remove = registry.include(roots)
    try {
      registry.getAll(viewing)
    } catch (error) {
      remove()
      throw error
    }
    state.hosts.set(key, registry)
    emit()
    return () => {
      if (state.hosts.get(key) !== registry) return
      state.hosts.delete(key)
      remove()
      emit()
    }
  }
  const selected = (scope) => {
    if (scope !== undefined && scope !== null) {
      const entry = state.agents.get(scope)
      if (entry?.host) return entry.host.registry
    }
    return state.hosts.get(undefined)
  }
  const root = {
    register(definition) {
      state.global.push(definition)
      state.rootRegistrations.push(definition)
      emit()
      return () => {
        const index = state.global.indexOf(definition)
        if (index >= 0) state.global.splice(index, 1)
        emit()
      }
    },
    get(name, scope) {
      const host = selected(scope)
      return host ? host.get(name, scope) : baseGet(name, scope)
    },
    getAll(scope) {
      const host = selected(scope)
      return host ? host.getAll(scope) : baseGetAll(scope)
    },
    setHosts(registry) {
      return installHost(undefined, registry, undefined)
    },
    restrict() {
      throw new Error('tools.restrict() requires a scoped context')
    },
  }
  const host = {
    state,
    routes: new Map(),
    events,
    services,
    ctx: {
      get(name) {
        if (services[name] !== undefined) return services[name]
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
      inject(names, callback) {
        const webServer = {
          register(route) {
            host.routes.set(route.path, route.handler)
            return () => host.routes.delete(route.path)
          },
        }
        callback({
          get: (name) => (names.includes('webServer') && name === 'webServer' ? webServer : undefined),
          effect: () => () => {},
        })
      },
      effect(fn) {
        const dispose = fn()
        return typeof dispose === 'function' ? dispose : () => {}
      },
      tools: root,
      agents: {
        list: () => [],
        turnBoundaryOf: () => ({ lastTurn: 0 }),
      },
      systemPrompt: {
        section: () => () => {},
        context: () => () => {},
        assemble: async () => ({ sections: [], contexts: [] }),
        refreshContext: (assembly) => assembly,
        getSectionOrder: () => 0,
        getContextOrder: () => 0,
      },
    },
  }
  return host
}

function fakeAgent(sessionId, host) {
  const entry = { own: new Map(), includes: [], restrictions: [], host: null }
  const agent = { id: sessionId, sessionId, session: { id: sessionId, header: {} }, ctx: null }
  // agent 自身也是 scoped key:state.agents 以 agent 对象为 key。
  host.state.agents.set(agent, entry)
  const registerCalls = []
  const restrictCalls = []
  const tools = {
    register(definition) {
      if (entry.own.has(definition.name)) throw new Error(`tool "${definition.name}" is already registered in this scope`)
      for (const inclusion of entry.includes) {
        if (inclusion.disposed) continue
        const offered = inclusion.source.get(definition.name, agent)
        if (offered !== undefined && offered !== definition) throw compositionError(definition.name)
      }
      entry.own.set(definition.name, definition)
      registerCalls.push(definition)
      host.emitToolsChange?.()
      return () => {
        if (entry.own.get(definition.name) === definition) entry.own.delete(definition.name)
      }
    },
    include(source) {
      for (const definition of source.getAll(agent)) {
        const existing = entry.own.get(definition.name)
        if (existing !== undefined && existing !== definition) throw compositionError(definition.name)
        for (const inclusion of entry.includes) {
          if (inclusion.disposed) continue
          const offered = inclusion.source.get(definition.name, agent)
          if (offered !== undefined && offered !== definition) throw compositionError(definition.name)
        }
      }
      const inclusion = { source, disposed: false }
      entry.includes.push(inclusion)
      return () => {
        inclusion.disposed = true
        const index = entry.includes.indexOf(inclusion)
        if (index >= 0) entry.includes.splice(index, 1)
      }
    },
    restrict(filter) {
      const record = { filter, disposed: false }
      restrictCalls.push(record)
      entry.restrictions.push(record)
      return () => {
        record.disposed = true
      }
    },
    setHosts(registry) {
      if (entry.host) throw new Error('Only one tool host registry may be set in each scope')
      const roots = {
        get: (name, viewer) => hostBaseGet(host, name, viewer),
        getAll: (viewer) => hostBaseGetAll(host, viewer),
      }
      const remove = registry.include(roots)
      try {
        registry.getAll(agent)
      } catch (error) {
        remove()
        throw error
      }
      entry.host = { registry }
      host.emitToolsChange?.()
      return () => {
        if (entry.host?.registry !== registry) return
        entry.host = null
        remove()
        host.emitToolsChange?.()
      }
    },
  }
  agent.ctx = {
    on: () => () => {},
    tools,
    systemPrompt: {
      section: () => () => {},
      context: () => () => {},
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  host.emitToolsChange = () => {
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
  }
  return { agent, entry, registerCalls, restrictCalls, include: tools.include }
}

// 这两个读函数在 fakeAgent 里通过闭包调用;放到模块级以便在 entry 未挂到 host 前也能访问。
function hostBaseGetAll(host, scope) {
  const entry = host.state.agents.get(scope)
  if (!entry) return [...host.state.global]
  const denied = new Set(entry.restrictions.filter((record) => !record.disposed).flatMap((record) => [...record.filter.deny]))
  const merged = new Map()
  for (const definition of host.state.global) if (!denied.has(definition.name)) merged.set(definition.name, definition)
  for (const inclusion of entry.includes) {
    if (inclusion.disposed) continue
    for (const definition of inclusion.source.getAll(scope)) merged.set(definition.name, definition)
  }
  for (const definition of entry.own.values()) merged.set(definition.name, definition)
  return [...merged.values()]
}
function hostBaseGet(host, name, scope) {
  return hostBaseGetAll(host, scope).find((definition) => definition.name === name)
}

function withHome(profiles, run) {
  const home = mkdtempSync(join(tmpdir(), 'scc-tool-view-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 3,
    lastUsedId: profiles[0].id,
    profiles,
    sessions: Object.fromEntries(profiles.map((profile) => [profile.session, profile.id])),
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  return Promise.resolve()
    .then(() => run())
    .finally(() => {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    })
}

function profile(id, session, groups, extra = {}) {
  return {
    id,
    name: id,
    description: '',
    session,
    prompt: { override: true, text: '' },
    contexts: {},
    sections: {},
    channels: {},
    groups,
    servers: {},
    tools: {},
    summaries: {},
    ...extra,
  }
}

function cuaSource(definition) {
  return {
    get: (name) => (name === definition.name ? definition : undefined),
    getAll: () => [definition],
  }
}

async function boot(host, fake) {
  apply(host.ctx)
  host.ctx.agents.list = () => [fake.agent]
  const created = host.events.get('agent/created')?.[0]?.listener
  assert.equal(typeof created, 'function')
  await created({ agent: fake.agent })
}

async function snapshot(host) {
  const handler = host.routes.get('/session-context-config/api/state')
  assert.equal(typeof handler, 'function')
  const response = {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = String(body ?? '') },
  }
  await handler({
    method: 'GET',
    url: 'http://127.0.0.1:29697/session-context-config/api/state',
    headers: { host: '127.0.0.1:29697' },
  }, response)
  assert.equal(response.status, 200)
  return JSON.parse(response.body)
}

async function sessionStatus(host, id) {
  const handler = host.routes.get('/session-context-config/api/session')
  assert.equal(typeof handler, 'function')
  const response = {
    status: 0,
    body: '',
    writeHead(status) { this.status = status },
    end(body) { this.body = String(body ?? '') },
  }
  await handler({
    method: 'GET',
    url: `http://127.0.0.1:29697/session-context-config/api/session?id=${encodeURIComponent(id)}`,
    headers: { host: '127.0.0.1:29697' },
  }, response)
  assert.equal(response.status, 200)
  return JSON.parse(response.body)
}

test('宿主视图拦截:同作用域 include 的 cua_run_code 也能被延迟,不触发同层撞名', async () => {
  await withHome([profile('defer-other', 's1', { other: 'defer' })], async () => {
    const host = fakeHost()
    host.state.global = [tool('read')]
    const fake = fakeAgent('s1', host)
    const original = tool('cua_run_code', { execute: async (args) => `ran:${String(args?.cua_run_code ?? '')}` })
    fake.include(cuaSource(original))
    await boot(host, fake)

    // 新路径不再往 agent 作用域 register 占位,所以同层 include 不会撞名。
    assert.equal(fake.registerCalls.some((definition) => definition.name === 'cua_run_code'), false)
    assert.equal(fake.entry.host !== null, true, '应安装 agent 作用域 host 视图')
    const view = host.ctx.tools.getAll(fake.agent)
    const deferred = view.find((definition) => definition.name === 'cua_run_code')
    assert.ok(deferred, '延迟工具仍在声明表里')
    assert.match(deferred.description, /^【延迟】/)
    assert.equal(deferred.parameters.properties.cua_run_code.description, undefined, '占位参数应剥掉说明')
    // 同一原定义重复读取返回同一对象:ToolStep 的准入按对象身份校验。
    assert.equal(host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'cua_run_code'), deferred)
    assert.equal(await deferred.execute({ cua_run_code: 'ok' }, {}), 'ran:ok', '占位保留原 execute')
    assert.equal(view.find((definition) => definition.name === 'read').description, tool('read').description, '未延迟工具原样')

    // tool_search 照常注入,并能取回完整定义。
    const search = host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'tool_search')
    assert.ok(search)
    const found = await search.execute({ query: 'cua_run_code' }, { agent: fake.agent })
    assert.deepEqual(found.matched, ['cua_run_code'])
    assert.match(found.definitions, /cua_run_code 的完整描述第一句/)

    // 面板目录不能因为实时视图是占位而漏掉这个 agent 作用域 include 的工具。
    const snap = await snapshot(host)
    const catalogTool = snap.tools.find((item) => item.name === 'cua_run_code')
    assert.ok(catalogTool, '目录应补回 cua_run_code 原始行')
    assert.match(catalogTool.description, /完整描述第一句/)
    assert.equal(catalogTool.readonly, false)
    assert.equal(snap.toolState?.mode, 'host-view')
    assert.deepEqual(snap.diagnostics.filter((item) => String(item.source).startsWith('defer:')), [])
  })
})

test('宿主视图拦截:关闭档位真的隐藏同作用域 include 的工具', async () => {
  await withHome([profile('off-other', 's2', { other: 'off' })], async () => {
    const host = fakeHost()
    host.state.global = [tool('read')]
    const fake = fakeAgent('s2', host)
    fake.include(cuaSource(tool('cua_run_code')))
    await boot(host, fake)

    const names = host.ctx.tools.getAll(fake.agent).map((definition) => definition.name)
    assert.equal(names.includes('cua_run_code'), false)
    assert.equal(names.includes('read'), true)
    assert.equal(host.ctx.tools.get('cua_run_code', fake.agent), undefined)
    assert.equal(fake.restrictCalls.length, 0, '新路径不靠 restrict 隐藏')
  })
})

test('宿主视图刷新:工具表变化后未变化的占位沿用对象身份,新延迟工具补占位', async () => {
  await withHome([profile('refresh-view', 's3', { other: 'defer' })], async () => {
    const host = fakeHost()
    host.state.global = [tool('read')]
    const fake = fakeAgent('s3', host)
    fake.include(cuaSource(tool('cua_run_code')))
    await boot(host, fake)
    const first = host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'cua_run_code')
    assert.ok(first)

    host.state.global.push(tool('other_b'))
    host.emitToolsChange()
    await tick()
    const afterAdd = host.ctx.tools.getAll(fake.agent)
    assert.equal(afterAdd.find((definition) => definition.name === 'cua_run_code'), first, '未变化的占位保持同一对象')
    assert.match(afterAdd.find((definition) => definition.name === 'other_b').description, /^【延迟】/)

    host.state.global = host.state.global.filter((definition) => definition.name !== 'other_b')
    host.emitToolsChange()
    await tick()
    const afterRemove = host.ctx.tools.getAll(fake.agent)
    assert.equal(afterRemove.some((definition) => definition.name === 'other_b'), false)
    assert.equal(afterRemove.find((definition) => definition.name === 'cua_run_code'), first)
  })
})

test('tool-exec-host 出现即降级:不装宿主视图,同层 include 的工具只读并说明原因', async () => {
  await withHome([profile('degraded', 's4', { devtools: 'defer', other: 'off' })], async () => {
    const host = fakeHost({ toolExecHosts: { hosts: () => [] } })
    // 模拟 tool-exec-host 已经占住 unscoped 的 host 槽位:它只委托根视图。
    const execHost = {
      register() { throw new Error('host registry has no tools of its own') },
      include(roots) { this.roots = roots; return () => { this.roots = null } },
      get(name, scope) { return this.roots?.get(name, scope) },
      getAll(scope) { return this.roots?.getAll(scope) ?? [] },
    }
    host.ctx.tools.setHosts(execHost)
    host.state.global = [tool('read'), tool('plugin_manager')]
    const fake = fakeAgent('s4', host)
    fake.include(cuaSource(tool('cua_run_code')))
    await boot(host, fake)

    // 旧路径:普通全局工具 plugin_manager 仍靠 register/restrict 延迟;include 工具拦不住。
    assert.equal(fake.entry.host, null, '降级后不得安装宿主视图')
    assert.equal(host.state.hosts.get(undefined), execHost, '不得覆盖 tool-exec-host 的宿主视图')
    assert.equal(fake.registerCalls.some((definition) => definition.name === 'cua_run_code'), false, '不应尝试注册必然撞名的占位')
    assert.ok(fake.registerCalls.some((definition) => definition.name === 'plugin_manager'))
    const names = host.ctx.tools.getAll(fake.agent).map((definition) => definition.name)
    assert.equal(names.includes('cua_run_code'), true, '降级后 include 工具保持完整可见')
    assert.equal(names.includes('read'), true)

    const snap = await snapshot(host)
    assert.equal(snap.toolState?.mode, 'degraded')
    assert.equal(snap.toolState?.degraded, true)
    assert.match(snap.toolState?.reason ?? '', /tool-exec-host/)
    assert.deepEqual(snap.toolState?.blocked, ['cua_run_code'])
    const blocked = snap.tools.find((item) => item.name === 'cua_run_code')
    assert.equal(blocked?.readonly, true)
    assert.match(blocked?.readonlyReason ?? '', /tool-exec-host/)
    const normal = snap.tools.find((item) => item.name === 'plugin_manager')
    assert.equal(normal?.readonly, false)
    assert.deepEqual(snap.diagnostics.filter((item) => String(item.source).startsWith('defer:')), [])
    // /api/session 的逐工具状态同样把拦不住的 cua_run_code 报成开启 + 只读原因。
    const status = await sessionStatus(host, 's4')
    const cuaRow = status.tools.find((item) => item.name === 'cua_run_code')
    assert.equal(cuaRow?.state, 'on')
    assert.equal(cuaRow?.readonly, true)
    assert.match(cuaRow?.readonlyReason ?? '', /tool-exec-host/)
  })
})

test('降级是动态的:tool-exec-host 装载后撤视图,卸载后恢复宿主视图', async () => {
  await withHome([profile('switch-mode', 's5', { other: 'defer' })], async () => {
    const host = fakeHost()
    host.state.global = [tool('read')]
    const fake = fakeAgent('s5', host)
    fake.include(cuaSource(tool('cua_run_code')))
    await boot(host, fake)
    assert.ok(fake.entry.host)
    assert.match(host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'cua_run_code').description, /^【延迟】/)

    host.services.toolExecHosts = { hosts: () => [] }
    host.emitToolsChange()
    await tick()
    assert.equal(fake.entry.host, null, '检测到 tool-exec-host 后撤掉宿主视图')
    assert.equal(host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'cua_run_code').description, tool('cua_run_code').description)

    delete host.services.toolExecHosts
    host.emitToolsChange()
    await tick()
    assert.ok(fake.entry.host, 'tool-exec-host 卸载后恢复宿主视图')
    assert.match(host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'cua_run_code').description, /^【延迟】/)
  })
})

test('宿主视图下的延迟 ask 仍合并等待改写并保留 timeout 声明', async () => {
  const calls = { askTimed: [] }
  const userQuestions = {
    ask: async () => ({ answers: [] }),
    askTimed: async (request, callId, timeoutMs) => {
      calls.askTimed.push({ request, callId, timeoutMs })
      return { pending: true, callId }
    },
  }
  await withHome([{ ...profile('defer-ask-view', 's6', { interaction: 'defer' }), askUserTimeout: 15 }], async () => {
    const host = fakeHost({ userQuestions })
    host.state.global = [officialDefinition(), tool('read')]
    const fake = fakeAgent('s6', host)
    await boot(host, fake)

    assert.equal(fake.registerCalls.some((definition) => definition.name === 'ask_user_question'), false)
    const merged = host.ctx.tools.getAll(fake.agent).find((definition) => definition.name === 'ask_user_question')
    assert.ok(merged)
    assert.match(merged.description, /^【延迟】/)
    assert.equal(merged.parameters.properties.questions.description, undefined)
    assert.ok(merged.parameters.properties.timeout, '延迟占位骨架里仍带 timeout 声明')
    const value = await merged.execute({ questions: [{ id: 'scope', question: '要哪个?' }] }, { agent: fake.agent, callId: 'call-1' })
    assert.equal(value.pending, true)
    assert.deepEqual(calls.askTimed.map((call) => [call.callId, call.timeoutMs]), [['call-1', 15_000]])
  })
})

test('降级时拦不住的工具:配套段按开启判定,面板也按开启统计', () => {
  const profile = { groups: { cua: 'off' }, servers: {}, tools: {} }
  // 无降级信息时,cua 组关闭会把 cua / cua_run_code 都判成关闭,连带撤回它的配套段。
  assert.equal(hiddenCompanionSection(profile, 'computer-use:cua-driver-native'), true)
  assert.equal(hiddenCompanionSection(profile, 'computer-use:dsh-cua'), true)
  // 降级路径把拦不住的 cua_run_code 记进 blocked:它实际仍注入,配套段不能撤回。
  assert.equal(hiddenCompanionSection(profile, 'computer-use:cua-driver-native', { blocked: new Set(['cua_run_code']) }), false)
  // 客户端统计同样按 readonly 恒为开启,与 Host 计划口径一致。
  assert.equal(effective(profile, { name: 'cua_run_code', group: 'cua', readonly: true }), 'on')
  assert.equal(effective(profile, { name: 'cua_run_code', group: 'cua' }), 'off')
})
