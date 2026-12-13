/**
 * 宿主保留名(PTC 程序入口 `run_code`)的回归。
 *
 * 事实依据(checkout):`packages/core/tools/src/contracts.ts` 的 `RUN_CODE_NAME`,
 * `entries.ts` 的「cannot be registered or shadowed」与 `index.ts` `restrict()` 的
 * 「cannot name reserved PTC program entry」——名字一旦进 `restrict().deny`,宿主整条抛错。
 *
 * 三条判据:
 * 1. `planFor` 跳过保留名:既不隐藏(避免 restrict 抛错)也不延迟(宿主禁止遮蔽);
 * 2. `applyTo` 里 restrict 抛错只降级为「不裁」+ 诊断,不能让整次档位应用中断;
 * 3. `/api/state` 的工具目录把保留名标成只读(`readonly: true`),面板据此禁用开关。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createCatalog } from '../src/host/catalog.ts'
import { DEFER, OFF } from '../src/host/constants.ts'
import { createProfileRuntime } from '../src/host/profiles.ts'

const RESERVED = 'run_code'
const ORDINARY = 'some_other_tool'

/**
 * 一份「够大」的定义:延迟判据要求占位省下的量**超过**【延迟】标记成本,
 * 一句话 + 无参数说明的小工具会被判成「不值得延迟」,测不出保留名与普通工具的差别。
 */
function bigTool(name) {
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

function profile(overrides = {}) {
  const slot = () => ({ enabled: true, override: false, text: '' })
  return {
    id: 'p',
    name: 'p',
    description: '',
    prompt: { prefix: slot(), suffix: slot() },
    contexts: {},
    sections: {},
    baseline: {},
    channels: {},
    groups: {},
    servers: {},
    tools: {},
    summaries: {},
    ...overrides,
  }
}

/** 最小 root ctx:planFor 不用任何服务,applyTo 只用 tools.view 读继承层名单。 */
function rootCtx({ inherited = [], sections = [], restrictThrows = false, registers = [], notes = [] } = {}) {
  return {
    get: () => undefined,
    tools: { view: () => ({ restrictableNames: inherited }) },
    systemPrompt: { assemble: async () => ({ sections, contexts: [] }) },
    // applyTo 的诊断走 createProfileRuntime 的 note 回调,不在这里。
    registers,
    notes,
  }
}

function runtime(ctx, profiles = []) {
  return createProfileRuntime(ctx, { state: { profiles, sessions: {} } }, {
    sessionIdOf: () => 's1',
    sessionOf: () => ({ id: 's1', header: {} }),
    definitionsOf: () => [],
  }, (source, error) => {
    ctx.notes.push({ source, message: String(error?.message ?? error) })
  })
}

test('planFor:宿主保留名不进 hidden,也不进 deferred', () => {
  const definitions = [bigTool(RESERVED), bigTool(ORDINARY)]
  // other 组关闭:普通工具被隐藏,保留名必须留原样——把它写进 deny 会让 restrict 整条抛错。
  const off = runtime(rootCtx()).planFor(profile({ groups: { other: OFF }, tools: { [RESERVED]: OFF } }), definitions)
  assert.equal(off.hidden.includes(RESERVED), false, '保留名不许进 hidden')
  assert.equal(off.hidden.includes(ORDINARY), true, '同组的普通工具照旧隐藏')
  // other 组延迟:普通工具进延迟,保留名既不隐藏也不延迟(宿主禁止遮蔽)。
  const deferred = runtime(rootCtx()).planFor(profile({ groups: { other: DEFER }, tools: { [RESERVED]: OFF } }), definitions)
  assert.equal(deferred.deferred.has(RESERVED), false, '保留名不许进 deferred')
  assert.equal(deferred.hidden.includes(RESERVED), false)
  assert.equal(deferred.deferred.has(ORDINARY), true, '同组的普通工具照旧延迟')
})

test('applyTo:restrict 抛错降级为「不裁」,其余照常落地并留诊断', async () => {
  const sections = []
  const ctx = rootCtx({ inherited: [ORDINARY] })
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: {} },
    ctx: {
      on: () => () => {},
      tools: {
        restrict() {
          throw new Error('tools.restrict() cannot name reserved PTC program entry "run_code"; restrict the tools programs call instead')
        },
        register: () => () => {},
      },
      systemPrompt: {
        section(section) {
          sections.push(section)
          return () => {}
        },
        context: () => () => {},
        getSectionOrder: () => 0,
        getContextOrder: () => 0,
      },
    },
  }
  const profiles = runtime(ctx, [profile({
    groups: { other: OFF },
    prompt: { prefix: { enabled: true, override: true, text: '我的人设' }, suffix: { enabled: true, override: false, text: '' } },
  })])
  // 不抛错 = 档位应用没有中断(改造前这里会让整次应用中断在人设/上下文之前)。
  await profiles.applyTo(agent, 'p')
  assert.equal(ctx.notes.filter((entry) => entry.source === 'restrict').length, 1, '降级要留诊断,不能静默不裁')
  assert.ok(profiles.applied.get('s1'), '档位仍记为已应用')
  assert.equal(
    sections.some((section) => section.name === 'deployment:persona-prefix' && section.text === '我的人设'),
    true,
    'restrict 失败之后的人设注册照常执行',
  )
})

test('applyTo:dispose 之后（含探测等待期间）迟到的应用不再注册', async () => {
  let releaseProbe
  const gate = new Promise((resolve) => { releaseProbe = resolve })
  const sections = []
  const ctx = {
    notes: [],
    get: () => undefined,
    tools: { view: () => ({ restrictableNames: [] }) },
    // 独占探测卡在这里:模拟 teardown 正好落在 applyTo 唯一的 await 点上。
    systemPrompt: {
      assemble: async () => {
        await gate
        return { sections: [], contexts: [] }
      },
    },
  }
  const agent = {
    id: 's1',
    sessionId: 's1',
    session: { id: 's1', header: {} },
    ctx: {
      on: () => () => {},
      tools: { register: () => () => {} },
      systemPrompt: {
        section(section) {
          sections.push(section)
          return () => {}
        },
        context: () => () => {},
        getSectionOrder: () => 0,
        getContextOrder: () => 0,
      },
    },
  }
  const profiles = runtime(ctx, [profile({
    prompt: { prefix: { enabled: true, override: true, text: '我的人设' }, suffix: { enabled: true, override: false, text: '' } },
  })])
  const inFlight = profiles.applyTo(agent, 'p')
  profiles.dispose()
  releaseProbe()
  const plan = await inFlight
  assert.deepEqual(plan.hidden, [])
  assert.equal(sections.length, 0, '已卸载:探测回来之后一个段都不注册')
  assert.equal(profiles.applied.size, 0, '也不记成已应用')
  // 卸载之后才发起的调用同样早退(入口那一判)。
  await profiles.applyTo(agent, 'p')
  assert.equal(sections.length, 0)
})

test('catalog:宿主保留名标 readonly,面板据此只读', async () => {
  const registry = {
    async list() {
      return [{ id: 'standard', name: '标准' }]
    },
    async acquireScope(id) {
      return { key: { id }, [Symbol.asyncDispose]: async () => {} }
    },
  }
  const ctx = {
    get(name) {
      if (name === 'agentPresets') return registry
      return undefined
    },
    tools: {
      schemas: () => [
        { name: RESERVED, description: 'Program entry', parameters: { type: 'object', properties: {} } },
        { name: 'read', description: 'Read a file', parameters: { type: 'object', properties: {} } },
      ],
    },
  }
  const catalog = createCatalog(ctx, () => {}, { resolveMany: async () => {}, resolve: () => undefined })
  const value = await catalog.buildCatalog()
  const byName = new Map(value.tools.map((tool) => [tool.name, tool]))
  assert.equal(byName.get(RESERVED)?.readonly, true)
  assert.equal(byName.get('read')?.readonly, false)
})
