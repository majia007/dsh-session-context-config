/**
 * 预设独占系统提示词(`complete`)的接管回归。
 *
 * 事实依据(checkout):
 * - `packages/preset/persona/src/index.ts` 把人设前缀注册成 `complete: true`,后缀是普通段;
 * - `packages/core/system-prompt/src/index.ts` 在 waterfall **之后**把 complete 段恢复成唯一一段,
 *   所以插件在 agent 作用域注册的人设段会被整段压掉——用户勾了覆盖却没反应(静默失效);
 * - 只有按**同名**注册一份不带 `complete` 的普通段才能接管(作用域越近越优先,同名覆盖)。
 *
 * 这里钉住四条判据:不动人设时不注册也不干跑、动了的接管方式、只覆盖 suffix 时一并接管 prefix、
 * 以及独占段名不是人设槽位时的同名接管。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'

const PRESET_PERSONA = '预设独占人设：你是示例助手。'
/** 宿主内置人设行在 complete 模式下的装配结果:唯一一段、标记 complete、order 取 prefix 槽位。 */
const COMPLETE_SECTION = { name: 'deployment:persona-prefix', text: PRESET_PERSONA, complete: true, order: 0 }

function fakeHost({ sections = [COMPLETE_SECTION] } = {}) {
  const events = new Map()
  /** 干跑装配的调用记录:不动人设的档位不该付这次成本。 */
  const assembleCalls = []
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
    tools: { register: () => () => {}, schemas: () => [], definitions: () => [], view: () => ({ restrictableNames: [] }) },
    agents: { list: () => [], roots: () => [], turnBoundaryOf: () => ({ lastTurn: 0 }) },
    systemPrompt: {
      section: () => () => {},
      async assemble(input) {
        assembleCalls.push(input)
        return { sections, contexts: [], variables: {} }
      },
      refreshContext: (assembly) => assembly,
    },
  }
  return { ctx, events, assembleCalls }
}

/** agent 作用域的段注册记录;只关心 deployment:persona-* 与独占段本身。 */
function fakeAgent() {
  const sections = []
  const ctx = {
    on: () => () => {},
    tools: { restrict: () => () => {}, register: () => () => {} },
    systemPrompt: {
      section(section) {
        sections.push(section)
        return () => {}
      },
      context: () => () => {},
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  return { agent: { id: 's1', sessionId: 's1', session: { id: 's1', header: {} }, ctx }, sections }
}

/** 写一份只有一个档位 `x` 的状态文件并把它套到会话 s1 上,返回该 agent 的段注册记录。 */
async function applyWith(profileOverrides, hostOptions) {
  const home = mkdtempSync(join(tmpdir(), 'scc-exclusive-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 4,
    lastUsedId: 'x',
    profiles: [{ id: 'x', name: '独占测试', ...profileOverrides }],
    sessions: { s1: 'x' },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const host = fakeHost(hostOptions)
    apply(host.ctx)
    const { agent, sections } = fakeAgent()
    const created = host.events.get('agent/created')?.[0]?.listener
    assert.equal(typeof created, 'function')
    await created({ agent })
    return {
      ...host,
      sections,
      personaSections: sections.filter((section) => String(section.name ?? '').startsWith('deployment:persona-')),
    }
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
}

const slot = (override, text = '', enabled = true) => ({ enabled, override, text })

test('独占会话 + 档位不动人设:不注册人设段,也不为探测付一次干跑', async () => {
  const { personaSections, assembleCalls } = await applyWith({})
  // 不接管 = 独占照旧生效。面板负责提示「段开关在该会话里没有对象」,代码不做补偿。
  assert.deepEqual(personaSections, [])
  assert.equal(assembleCalls.length, 0, '人设没被覆盖/关闭时不该跑一次干跑装配')
})

test('独占会话 + 只覆盖 suffix:插件一并接管 prefix(照抄预设原文、不带 complete)', async () => {
  const { personaSections, assembleCalls } = await applyWith({
    prompt: { prefix: slot(false), suffix: slot(true, '我的收尾叮嘱') },
  })
  assert.equal(assembleCalls.length, 1, '动了人设才需要干跑一次装配来读独占段原文')
  const prefix = personaSections.find((section) => section.name === 'deployment:persona-prefix')
  assert.ok(prefix, '只覆盖 suffix 时必须一并接管 prefix,否则独占段照样把覆盖压掉')
  assert.equal(prefix.text, PRESET_PERSONA, '接管时正文照抄预设原文,不丢预设人设')
  assert.equal(Object.hasOwn(prefix, 'complete'), false, '接管段一旦带 complete 就又变回独占')
  const suffix = personaSections.find((section) => section.name === 'deployment:persona-suffix')
  assert.equal(suffix?.text, '我的收尾叮嘱')
})

test('独占会话 + 覆盖 prefix:用覆盖文本接管,不再独占', async () => {
  const { personaSections } = await applyWith({ prompt: { prefix: slot(true, '我的人设'), suffix: slot(false) } })
  const prefix = personaSections.find((section) => section.name === 'deployment:persona-prefix')
  assert.equal(prefix?.text, '我的人设')
  assert.equal(Object.hasOwn(prefix, 'complete'), false)
  // 没覆盖、也没关闭的 suffix 槽位照旧不注册(沿用部署文本)。
  assert.equal(personaSections.some((section) => section.name === 'deployment:persona-suffix'), false)
})

test('独占会话 + 关闭 prefix:注册空影子,独占语义随之消失', async () => {
  const { personaSections } = await applyWith({ prompt: { prefix: slot(false, '', false), suffix: slot(false) } })
  const prefix = personaSections.find((section) => section.name === 'deployment:persona-prefix')
  assert.equal(prefix?.text, '', '关掉人设 = 不发送;同名空影子同时接管掉了 complete')
  assert.equal(Object.hasOwn(prefix, 'complete'), false)
})

test('非独占会话 + 覆盖 prefix:行为不变(不额外注册任何段)', async () => {
  const { personaSections, assembleCalls } = await applyWith(
    { prompt: { prefix: slot(true, '我的人设'), suffix: slot(false) } },
    { sections: [{ name: 'deployment:persona-prefix', text: '部署人设' }] },
  )
  assert.equal(assembleCalls.length, 1, '动了人设就干跑一次,确认有没有独占段')
  assert.deepEqual(personaSections.map((section) => [section.name, section.text]), [
    ['deployment:persona-prefix', '我的人设'],
  ])
})

test('独占段名不是人设槽位:按同名接管,正文照抄原文', async () => {
  const exclusive = { name: 'preset:exclusive', text: 'EXCLUSIVE PROMPT', complete: true, order: 640 }
  const { personaSections, sections } = await applyWith(
    { prompt: { prefix: slot(false), suffix: slot(true, '我的收尾叮嘱') } },
    { sections: [exclusive] },
  )
  const takeover = sections.find((section) => section.name === 'preset:exclusive')
  assert.ok(takeover, '换成别的段名也要接管,否则用户的人设覆盖与段开关全部没有对象')
  assert.equal(takeover.text, 'EXCLUSIVE PROMPT')
  assert.equal(Object.hasOwn(takeover, 'complete'), false)
  assert.equal(takeover.order, 640, '接管段沿用独占段原来的位置')
  assert.equal(personaSections.find((section) => section.name === 'deployment:persona-suffix')?.text, '我的收尾叮嘱')
})
