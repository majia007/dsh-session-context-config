/**
 * 延迟占位的增量刷新回归。
 *
 * 宿主的每个 step 有一份按「定义 + 注册」对象身份比对的准入集:工具表变化后如果
 * 整份 release→重注册,该 step 内所有延迟工具都会报 unknown tool(真机现场:
 * governance 重载触发 tools/change,去抖落在下一步,plugin_manager 与
 * cordis_inspect_query 连续两次 UNKNOWN_TOOL,再下一步自愈)。
 *
 * 这里用最小假 ctx 固定住「未变化的工具不得重新注册」这条契约。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { officialDefinition } from './fixtures/ask-tool.mjs'
import { assertHostOutputSchema } from './host-schema.mjs'

const tick = (ms = 360) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * 一份「够大」的工具定义:运行时只在占位省得过【延迟】标记成本时才延迟,
 * 所以测试里的延迟工具必须像真实工具那样带第二句描述与参数说明。
 */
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

/**
 * 假宿主:工具表可增删,记录根作用域注册(tool_search)与事件监听。
 *
 * 关键一:`definitions()` 要把 agent 作用域的注册叠回工具表——本作用域的影子遮住同名继承工具。
 * 关键二:**生效中的 restrict 要过滤继承层**(0.3.0 的 `getAll` 就是 `visible()`,见
 * `packages/core/tools/src/index.ts`;本作用域注册不受影响)。旧版这里不过滤,于是
 * 「拿被自己裁过的表重算」这条真机坏路在单测里永远看不见。
 */
function fakeHost(services = {}, options = {}) {
  const events = new Map()
  const rootRegistrations = []
  /** definitions = 继承层(全局)注册;shadows = agent 作用域里的影子注册(延迟占位);restrictions = 生效中的 deny。 */
  const state = { definitions: [], shadows: [], restrictions: [] }
  const host = {
    state,
    routes: new Map(),
    emitToolsChange: () => { for (const hook of events.get('tools/change') ?? []) hook.listener() },
    rootRegistrations,
    events,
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
      tools: {
        register(definition) {
          rootRegistrations.push(definition)
          return () => {}
        },
        schemas: () => [],
        definitions: () => {
          const denied = new Set(
            state.restrictions.filter((record) => !record.disposed).flatMap((record) => [...record.filter.deny ?? []]),
          )
          const merged = new Map(
            state.definitions.filter((definition) => !denied.has(definition.name)).map((definition) => [definition.name, definition]),
          )
          for (const record of state.shadows) merged.set(record.definition.name, record.definition)
          return [...merged.values()]
        },
        // 0.3.0 没有这个面(宿主整个移除了 restrictableNames):默认不给,只有显式打桩的用例
        // 才模拟「宿主仍提供继承层名单」的那条旧路径(占位背后还有没有真实现要靠它判)。
        ...options.view === true
          ? { view: () => ({ restrictableNames: state.definitions.map((definition) => definition.name) }) }
          : {},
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

/** 假 agent:注册进宿主共享的 shadows(模拟本作用域影子),同时留档供断言。 */
function fakeAgent(sessionId, host, options = {}) {
  const registerCalls = []
  const live = host.state.shadows
  const restrictCalls = []
  const ctx = {
    on() {
      return () => {}
    },
    tools: {
      register(definition) {
        // 宿主只在 register 这一步校验 output.schema(`packages/core/tools/src/index.ts` 的
        // `assertSupportedJsonSchema(output.schema)`);参数 schema 不在此步校验(所以 MCP 工具
        // 参数里的 pattern / $schema 能注册成功),共享镜像照抄这条范围才不会误伤合法参数。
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
        // 真机 restrict 会进该作用域的层,宿主 getAll 随即按它过滤继承工具。
        host.state.restrictions.push(record)
        // 真机 ScopedLayers.effect 每次增/撤 restrict 都会同步派发 tools/change。
        if (options.emitOnRestrict === true) host.emitToolsChange()
        return () => {
          record.disposed = true
          if (options.emitOnRestrict === true) host.emitToolsChange()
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
  return {
    agent: { id: sessionId, sessionId, session: { id: sessionId, header: {} }, ctx },
    registerCalls,
    live,
    restrictCalls,
  }
}

function withHome(profiles, run) {
  const home = mkdtempSync(join(tmpdir(), 'scc-refresh-'))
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

function profile(id, session, groups) {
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
  }
}

test('工具表变化只增量刷新:已注册的延迟工具保持原定义对象,新工具补注册', async () => {
  await withHome([profile('defer-all', 's1', { devtools: 'defer' })], async () => {
    // 这条用例覆盖「宿主仍提供继承层名单」的路径:占位背后还有没有真实现要靠它判。
    // 0.3.0 已经去掉那个面,退化行为见下一条 restrict 用例。
    const host = fakeHost({}, { view: true })
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s1', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    const created = host.events.get('agent/created')?.[0]?.listener
    assert.equal(typeof created, 'function')
    await created({ agent: fake.agent })

    const firstPlaceholder = fake.registerCalls.find((definition) => definition.name === 'plugin_manager')
    assert.ok(firstPlaceholder, 'applyTo 没有为延迟工具注册占位')
    assert.equal(fake.registerCalls.filter((definition) => definition.name === 'plugin_manager').length, 1)
    // 非延迟工具(read)不注册占位。
    assert.equal(fake.registerCalls.some((definition) => definition.name === 'read'), false)

    // 模拟 governance 重载:工具表新增一个 devtools 组的延迟工具。
    host.state.definitions = [tool('plugin_manager'), tool('read'), tool('cordis_inspect_query')]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()

    // 核心断言:已存在的占位没有被重建(同一对象、只注册过一次)。
    const placeholders = fake.registerCalls.filter((definition) => definition.name === 'plugin_manager')
    assert.equal(placeholders.length, 1, 'refresh 不应重注册未变化的延迟工具')
    assert.equal(placeholders[0], firstPlaceholder)
    // 新工具补了占位,且带【延迟】标记。
    const added = fake.registerCalls.filter((definition) => definition.name === 'cordis_inspect_query')
    assert.equal(added.length, 1)
    assert.match(added[0].description, /^【延迟】/)

    // 工具消失:只撤销它自己,别人的注册身份不变。
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()

    const live = fake.live.map((record) => record.definition.name)
    assert.deepEqual(live, ['plugin_manager'])
    assert.equal(fake.registerCalls.filter((definition) => definition.name === 'plugin_manager').length, 1)
  })
})

test('hidden 面变化时重建 restrict,但不触碰延迟工具的注册对象', async () => {
  await withHome([profile('hide-tools', 's2', { devtools: 'off' })], async () => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s2', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    const created = host.events.get('agent/created')?.[0]?.listener
    await created({ agent: fake.agent })

    assert.equal(fake.restrictCalls.length, 1)
    assert.deepEqual(fake.restrictCalls[0].filter.deny, ['plugin_manager'])

    host.state.definitions = [tool('plugin_manager'), tool('read'), tool('cordis_inspect_query')]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()

    // 隐藏集合扩到两个工具 → 旧 restrict 撤销、新 restrict 重建。
    assert.equal(fake.restrictCalls.length, 2)
    assert.equal(fake.restrictCalls[0].disposed, true)
    assert.deepEqual(fake.restrictCalls[1].filter.deny.sort(), ['cordis_inspect_query', 'plugin_manager'])
    // 隐藏面变化不改写延迟注册(本档位没有延迟工具)。
    assert.equal(fake.registerCalls.length, 0)
    // 根作用域的 tool_search 只在有延迟工具时注册。
    assert.equal(host.rootRegistrations.some((definition) => definition.name === 'tool_search'), false)
  })
})

test('restrict 生效后重算仍按完整工具表:不能把 hidden 算成「当前可见那批」', async () => {
  // 真机现场(0.3.0):Chat 档位的会话 chip 报「开启 31 · 关闭 0」,而该会话请求里恰好是
  // 另外 18 个工具——宿主的 getAll 会按本插件的 restrict 过滤,重算若直接拿它当输入,
  // hidden 就变成「当前可见那批」,新旧 restrict 一撤一建,两个集合整个对调。
  await withHome([profile('hide-devtools', 's4', { devtools: 'off' })], async () => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('cordis_inspect_query'), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s4', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    // 初始:两个 devtools 工具被隐藏,read 可见(getAll 视图里只剩 read)。
    assert.deepEqual(fake.restrictCalls.at(-1).filter.deny.sort(), ['cordis_inspect_query', 'plugin_manager'])
    assert.deepEqual(host.ctx.tools.definitions().map((definition) => definition.name), ['read'])

    // 任意一次工具表变化触发重算(新增一个不属于任何关闭组的工具)。
    host.state.definitions = [...host.state.definitions, tool('web_search')]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()

    // 关键:重算后隐藏的仍是两个 devtools 工具,不能被换成「read」。
    assert.deepEqual(fake.restrictCalls.at(-1).filter.deny.sort(), ['cordis_inspect_query', 'plugin_manager'])
    assert.deepEqual(host.ctx.tools.definitions().map((definition) => definition.name).sort(), ['read', 'web_search'])
  })
})

test('definitionsForPlan 临时撤/装回 restrict 挂在重入守卫里:只读预览不触发去抖 refresh', async () => {
  await withHome([profile('hide-devtools', 's5', { devtools: 'off' })], async () => {
    const host = fakeHost()
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s5', host, { emitOnRestrict: true })
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })
    assert.equal(fake.restrictCalls.length, 1)

    const previewHandler = host.routes.get('/session-context-config/api/preview')
    assert.equal(typeof previewHandler, 'function')
    const response = {
      status: 0,
      body: '',
      writeHead(status) { this.status = status },
      end(body) { this.body = String(body ?? '') },
    }
    await previewHandler({
      method: 'GET',
      url: 'http://127.0.0.1:29697/session-context-config/api/preview?id=s5&profile=hide-devtools',
      headers: { host: '127.0.0.1:29697' },
    }, response)
    assert.equal(response.status, 200)
    assert.deepEqual(JSON.parse(response.body).hidden, ['plugin_manager'])
    // 预览期间临时撤掉并装回一次 restrict(计数 1 → 2);300ms 后不得再被自触发的 tools/change 拉进 refresh。
    assert.equal(fake.restrictCalls.length, 2)
    await tick()
    assert.equal(fake.restrictCalls.length, 2, '只读预览不应触发去抖 refresh')
    assert.equal(fake.restrictCalls[1].disposed, false)
  })
})

test('背后实现卸载时撤掉该占位;同名工具重新注册后按新定义重建', async () => {
  await withHome([profile('defer-all', 's3', { devtools: 'defer' })], async () => {
    // 同上:这条依赖「占位背后还有没有真实现」的判据,只有提供继承层名单的宿主才做得到。
    const host = fakeHost({}, { view: true })
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s3', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    // 第二个延迟工具出现 → 补占位。
    host.state.definitions = [tool('plugin_manager'), tool('read'), tool('cordis_inspect_query')]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()
    const before = fake.registerCalls.filter((definition) => definition.name === 'cordis_inspect_query').at(-1)
    assert.ok(before, '新增的延迟工具没有注册占位')

    // 背后实现卸载(插件被停用):占位必须随之撤销,否则会留下一个仍可调用的幽灵工具。
    host.state.definitions = [tool('plugin_manager'), tool('read')]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()
    assert.deepEqual(fake.live.map((record) => record.definition.name), ['plugin_manager'])
    assert.equal(fake.live[0].definition, fake.registerCalls.find((definition) => definition.name === 'plugin_manager'))

    // 同一工具重新注册且描述变了:按新定义重建占位,【延迟】只套一层。
    const upgraded = { ...tool('cordis_inspect_query'), description: '升级后的完整描述。第二句不该进摘要。' }
    host.state.definitions = [tool('plugin_manager'), tool('read'), upgraded]
    for (const hook of host.events.get('tools/change') ?? []) hook.listener()
    await tick()
    const rebuilt = fake.registerCalls.filter((definition) => definition.name === 'cordis_inspect_query').at(-1)
    assert.notEqual(rebuilt, before)
    assert.match(rebuilt.description, /^【延迟】升级后的完整描述。/)
    assert.equal((rebuilt.description.match(/【延迟】/g) ?? []).length, 1)
    assert.equal(rebuilt.parameters.properties.cordis_inspect_query.type, 'string')
    assert.deepEqual(fake.live.map((record) => record.definition.name).sort(), ['cordis_inspect_query', 'plugin_manager'])
  })
})

test('tool_search 自动注入:有其它延迟工具时完整注入,不生成占位', async () => {
  await withHome([profile('auto-search', 's8', { other: 'defer' })], async () => {
    const host = fakeHost()
    // tool_search 的完整定义由 syncToolSearch 注册到根作用域;这里放进 definitions
    // 模拟宿主 view() 能看到它。
    host.state.definitions = [tool('other_a'), tool('tool_search')]
    apply(host.ctx)

    const fake = fakeAgent('s8', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    assert.deepEqual(fake.registerCalls.map((definition) => definition.name), ['other_a'])
    assert.equal(fake.restrictCalls.length, 0)
    assert.equal(host.rootRegistrations.some((definition) => definition.name === 'tool_search'), true)
  })
})

test('tool_search 无其它延迟工具时 per-agent 隐藏,也不注册根搜索工具', async () => {
  await withHome([profile('no-defer', 's9', {})], async () => {
    const host = fakeHost()
    host.state.definitions = [tool('tool_search'), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s9', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    assert.equal(fake.registerCalls.length, 0)
    assert.deepEqual(fake.restrictCalls.map((record) => record.filter.deny), [['tool_search']])
    assert.equal(host.rootRegistrations.some((definition) => definition.name === 'tool_search'), false)
  })
})

test('tool_search 自动规则忽略 other 的 off:只要还有其它延迟工具就注入', async () => {
  await withHome([profile('auto-search-off-group', 's10', { mcp: 'defer', other: 'off' })], async () => {
    const host = fakeHost()
    host.state.definitions = [tool('mcp__srv__call'), tool('tool_search')]
    apply(host.ctx)

    const fake = fakeAgent('s10', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    assert.deepEqual(fake.registerCalls.map((definition) => definition.name), ['mcp__srv__call'])
    assert.equal(fake.restrictCalls.length, 0)
    assert.equal(host.rootRegistrations.some((definition) => definition.name === 'tool_search'), true)
  })
})

test('延迟档位的等待改写:占位与改写只注册一次,执行仍走 askTimed', async () => {
  const calls = { askTimed: [] }
  const userQuestions = {
    ask: async () => ({ answers: [] }),
    askTimed: async (request, callId, timeoutMs) => {
      calls.askTimed.push({ request, callId, timeoutMs })
      return { pending: true, callId }
    },
  }
  await withHome([{ ...profile('defer-ask', 's11', { interaction: 'defer' }), askUserTimeout: 15 }], async () => {
    const host = fakeHost({ userQuestions })
    host.state.definitions = [officialDefinition(), tool('read')]
    apply(host.ctx)

    const fake = fakeAgent('s11', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    // 延迟占位与等待改写只能有一份注册(分开注册会在同一作用域撞名)。
    const registered = fake.registerCalls.filter((definition) => definition.name === 'ask_user_question')
    assert.equal(registered.length, 1)
    const merged = registered[0]
    // 形状仍是占位:【延迟】摘要 + 骨架参数(延迟省的 token 没有被还原)。
    assert.match(merged.description, /^【延迟】/)
    assert.equal(merged.parameters.properties.questions.description, undefined)
    assert.equal(merged.parameters.properties.questions.items.properties.id.description, undefined)
    // 执行是改写版:到点返回 pending,不等宿主自己的等待策略。
    const value = await merged.execute(
      { questions: [{ id: 'scope', question: '要哪个?' }] },
      { agent: fake.agent, callId: 'call-1' },
    )
    assert.equal(value.pending, true)
    assert.deepEqual(calls.askTimed.map((call) => [call.callId, call.timeoutMs]), [['call-1', 15_000]])
    // 有延迟工具 → tool_search 照常注入。
    assert.equal(host.rootRegistrations.some((definition) => definition.name === 'tool_search'), true)
  })
})

test('占位省不过标记成本的工具不延迟:直接注入完整定义', async () => {
  await withHome([profile('defer-devtools', 's12', { devtools: 'defer' })], async () => {
    const host = fakeHost()
    // 小工具:一句话描述、没有参数说明——套上【延迟】标记后占位反而更长(见 worthDeferring)。
    const tiny = {
      name: 'cordis_inspect_get',
      description: 'Read one Cordis inspect query result.',
      parameters: { type: 'object', properties: { id: { type: 'string' } } },
    }
    host.state.definitions = [tiny, tool('plugin_manager')]
    apply(host.ctx)

    const fake = fakeAgent('s12', host)
    host.ctx.agents.roots = () => [fake.agent]
    host.ctx.agents.list = () => [fake.agent]
    await host.events.get('agent/created')?.[0]?.listener({ agent: fake.agent })

    // 同一组里够大的工具照常延迟,小工具不注册占位(= 完整定义照常进 tools 数组)。
    assert.deepEqual(fake.registerCalls.map((definition) => definition.name), ['plugin_manager'])
  })
})
