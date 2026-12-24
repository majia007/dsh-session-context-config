/**
 * ProfileToolView 直接单测 + 降级/只读工具的纯判定回归。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { effective } from '../src/client/state/resolve.ts'
import { createProfileToolView } from '../src/host/tool-view.ts'
import { hiddenCompanionSection, withPlaceholder } from '../src/host/tools.ts'

function tool(name, extra = {}) {
  return {
    name,
    description: `${name} 的完整描述第一句。第二句是边界提示，占位里不保留。`,
    parameters: {
      type: 'object',
      properties: { [name]: { type: 'string', description: '参数说明。' } },
    },
    execute: async (args) => `${name}:${String(args?.[name] ?? '')}`,
    ...extra,
  }
}

function sourceOf(list) {
  return {
    get: (name) => list.find((item) => item.name === name),
    getAll: () => list,
  }
}

test('get / getAll: 隐藏 hidden、按 derive 改写 deferred，未命中工具原样透传', async () => {
  const read = tool('read')
  const cua = tool('cua_run_code')
  const hidden = tool('pwsh')
  const view = createProfileToolView({
    plan: { hidden: ['pwsh'], deferred: new Map([['cua_run_code', '桌面控制']]) },
    derive: (_name, original, summary) => withPlaceholder(original, summary),
  })
  view.registry.include(sourceOf([read, cua, hidden]))

  assert.equal(view.registry.get('pwsh'), undefined)
  assert.equal(view.registry.get('read'), read)
  const deferred = view.registry.get('cua_run_code')
  assert.match(deferred.description, /^【延迟】桌面控制/)
  assert.equal(deferred.parameters.properties.cua_run_code.description, undefined)
  assert.equal(await deferred.execute({ cua_run_code: 'ok' }), 'cua_run_code:ok')

  const all = view.registry.getAll()
  assert.deepEqual(all.map((item) => item.name), ['read', 'cua_run_code'])
  assert.equal(all[1], deferred, '同一原定义重复读取返回同一对象身份')
})

test('updatePlan: 未变化项沿用缓存对象身份，summary / signature / 原定义变更即失效重建', () => {
  const cua = tool('cua_run_code')
  let sig = 'v1'
  let deriveCalls = 0
  const view = createProfileToolView({
    plan: { hidden: [], deferred: new Map([['cua_run_code', '摘要1']]) },
    signature: () => sig,
    derive: (_name, original, summary) => {
      deriveCalls += 1
      return withPlaceholder(original, `${summary}:${sig}`)
    },
  })
  let list = [cua]
  view.registry.include({ get: (name) => list.find((t) => t.name === name), getAll: () => list })

  const first = view.registry.get('cua_run_code')
  assert.equal(deriveCalls, 1)

  // 同计划/同摘要更新：缓存命中，保持同一对象身份。
  view.updatePlan({ hidden: ['other'], deferred: new Map([['cua_run_code', '摘要1']]) })
  assert.equal(view.registry.get('cua_run_code'), first)
  assert.equal(deriveCalls, 1)

  // summary 变化 → 重建。
  view.updatePlan({ hidden: [], deferred: new Map([['cua_run_code', '摘要2']]) })
  const bySummary = view.registry.get('cua_run_code')
  assert.notEqual(bySummary, first)
  assert.equal(deriveCalls, 2)

  // signature 变化 → 重建。
  sig = 'v2'
  const bySig = view.registry.get('cua_run_code')
  assert.notEqual(bySig, bySummary)
  assert.equal(deriveCalls, 3)

  // 原定义对象替换 → 重建。
  list = [tool('cua_run_code')]
  const byOriginal = view.registry.get('cua_run_code')
  assert.notEqual(byOriginal, bySig)
  assert.equal(deriveCalls, 4)
})

test('已是占位形态时不套第二层【延迟】；derive 抛错退回 withPlaceholder', () => {
  const already = { name: 'a', description: '【延迟】已占位（完整参数用 tool_search）', parameters: { type: 'object', properties: {} } }
  const b = tool('b')
  const view = createProfileToolView({
    plan: { hidden: [], deferred: new Map([['a', '再包一次'], ['b', '退回占位']]) },
    derive: () => { throw new Error('derive boom') },
  })
  view.registry.include(sourceOf([already, b]))

  assert.equal(view.registry.get('a'), already)
  const fallback = view.registry.get('b')
  assert.match(fallback.description, /^【延迟】退回占位/)
  assert.equal((fallback.description.match(/【延迟】/g) ?? []).length, 1)
})

test('bypass / register / include 卸载语义', () => {
  const read = tool('read')
  const hidden = tool('pwsh')
  const view = createProfileToolView({
    plan: { hidden: ['pwsh'], deferred: new Map([['read', '读文件']]) },
    derive: (_name, original, summary) => withPlaceholder(original, summary),
  })
  const detach = view.registry.include(sourceOf([read, hidden]))

  assert.throws(() => view.registry.register(read))

  const rawAll = view.bypass(() => view.registry.getAll())
  assert.deepEqual(rawAll, [read, hidden], 'bypass 读取完整未改写表')
  assert.equal(view.bypass(() => view.registry.get('pwsh')), hidden)

  assert.throws(() => view.bypass(() => { throw new Error('inner') }), /inner/)
  assert.equal(view.registry.get('pwsh'), undefined, 'bypass 抛错后恢复拦截')

  detach()
  assert.deepEqual(view.registry.getAll(), [])
})

test('降级时拦不住的工具:配套段按开启判定,面板也按开启统计', () => {
  const profile = { groups: { cua: 'off' }, servers: {}, tools: {} }
  assert.equal(hiddenCompanionSection(profile, 'computer-use:cua-driver-native'), true)
  assert.equal(hiddenCompanionSection(profile, 'computer-use:dsh-cua'), true)
  assert.equal(hiddenCompanionSection(profile, 'computer-use:cua-driver-native', { blocked: new Set(['cua_run_code']) }), false)
  assert.equal(effective(profile, { name: 'cua_run_code', group: 'cua', readonly: true }), 'on')
  assert.equal(effective(profile, { name: 'cua_run_code', group: 'cua' }), 'off')
})
