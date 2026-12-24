/**
 * 工具来源（createSourceIndex）与系统段来源（createSectionSources）回归：
 * 调用栈捕获 + dispose 撤拦截、MCP 优先级、官方目录兜底、未登记配套段检测、
 * 原型/自有属性精确还原、缺少 systemPrompt 优雅降级。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { KNOWN_TOOL_PACKAGES } from '../src/host/known-tools.ts'
import { createSectionSources } from '../src/host/section-sources.ts'
import { SELF_PACKAGE, createSourceIndex } from '../src/host/sources.ts'

function fakeContext(service) {
  return { get: (name) => (name === 'tools' ? service : undefined), tools: service }
}

test('来源: 注册时按调用栈捕获包名，卸载后不再拦截', () => {
  const calls = []
  const notes = []
  const service = { register(def) { calls.push(def.name); return () => {} } }
  const index = createSourceIndex(fakeContext(service), (s, e) => notes.push(`${s}: ${e}`))

  service.register({ name: 'demo_tool' })
  const source = index.resolve('demo_tool')
  assert.equal(source?.kind, 'plugin')
  assert.equal(source?.evidence, 'registry')
  assert.ok(typeof source?.label === 'string' && source.label.length > 0)
  assert.match(source?.detail ?? '', /@jia-tools\/dsh-session-context-config/)
  assert.deepEqual(calls, ['demo_tool'])

  index.dispose()
  service.register({ name: 'after_dispose' })
  assert.equal(index.resolve('after_dispose'), undefined)
  assert.deepEqual(notes, [])
})

test('来源: MCP 命名约定优先、未知工具不猜、官方目录单包条目可兜底解析', async () => {
  const service = { register: () => () => {} }
  const index = createSourceIndex(fakeContext(service), () => {})

  const mcp = index.resolve('mcp__github__search_issues')
  assert.equal(mcp?.kind, 'mcp')
  assert.equal(mcp?.evidence, 'mcp')
  assert.ok(mcp?.label.includes('github'))

  const connector = index.resolve('mcp_connector_slack')
  assert.equal(connector?.kind, 'mcp')
  assert.equal(connector?.evidence, 'mcp')
  assert.ok(typeof connector?.label === 'string' && connector.label.length > 0)

  await index.resolveMany([{ name: 'never_registered_tool' }])
  assert.equal(index.resolve('never_registered_tool'), undefined)
  assert.equal(index.report().patched, true)

  const [knownName, [knownPkg]] = Object.entries(KNOWN_TOOL_PACKAGES).find(([, pkgs]) => pkgs.length === 1)
  const builtin = index.resolve(knownName)
  assert.equal(builtin?.kind, 'plugin')
  assert.equal(builtin?.evidence, 'catalog')
  assert.ok(typeof builtin?.label === 'string' && builtin.label.length > 0)
  assert.equal(builtin?.detail.includes(knownPkg), true)
  index.dispose()
})

function fakePromptContext(service) {
  return { get: (name) => (name === 'systemPrompt' ? service : undefined) }
}

function stubSources(toolPackages, caller) {
  return { callerPackage: () => caller.value, toolPackages: () => toolPackages }
}

test('段来源: 同包既提供工具又注册未登记正文段 → 报未登记配套段', () => {
  const raw = { section: () => () => {} }
  const caller = { value: '@deepseek-ai/dsh-tool-agent-team' }
  const toolPackages = new Set([
    '@deepseek-ai/dsh-tool-agent-team',
    '@deepseek-ai/dsh-experimental-timeline',
    '@deepseek-ai/dsh-plan-mode',
    '@deepseek-ai/dsh-deliverable-file-references',
    SELF_PACKAGE,
  ])
  const notes = []
  const index = createSectionSources(fakePromptContext(raw), stubSources(toolPackages, caller), (s, e) => notes.push(`${s}: ${e}`))
  const register = (name) => raw.section({ name })

  register('team:policy') // 已登记成员表
  caller.value = '@deepseek-ai/dsh-experimental-timeline'
  register('timeline:planning') // 未登记 → 告警
  caller.value = '@deepseek-ai/dsh-plan-mode'
  register('plan:policy') // 已登记
  caller.value = '@deepseek-ai/dsh-deliverable-file-references'
  register('ui:deliverable-file-references') // 豁免
  caller.value = '@deepseek-ai/dsh-harness-dev-context'
  register('harness:source') // 非工具提供方
  caller.value = SELF_PACKAGE
  register('session-context-config:contract') // 自身段
  caller.value = undefined
  register('third-party:unknown') // 栈拿不到包名

  assert.deepEqual(index.unbound(), [{ section: 'timeline:planning', pkg: '@deepseek-ai/dsh-experimental-timeline' }])
  assert.deepEqual(index.report(), { patched: true, captured: 7 })
  assert.deepEqual(notes, [])
  index.dispose()
  assert.equal(index.report().patched, false)
})

test('段来源: dispose 区分原型/自有属性还原，缺 systemPrompt 优雅降级', () => {
  const toolPackages = new Set(['@deepseek-ai/dsh-experimental-timeline'])
  const caller = { value: '@deepseek-ai/dsh-experimental-timeline' }

  class FakePrompt { section() { return () => {} } }
  const protoInstance = new FakePrompt()
  const protoIndex = createSectionSources(fakePromptContext(protoInstance), stubSources(toolPackages, caller), () => {})
  protoInstance.section({ name: 'timeline:planning' })
  assert.equal(protoIndex.unbound().length, 1)
  protoIndex.dispose()
  assert.equal(Object.hasOwn(protoInstance, 'section'), false)

  const own = { section: () => () => {} }
  const ownOriginal = own.section
  const ownIndex = createSectionSources(fakePromptContext(own), stubSources(toolPackages, caller), () => {})
  ownIndex.dispose()
  assert.equal(own.section, ownOriginal)

  const empty = createSectionSources({ get: () => undefined }, stubSources(toolPackages, caller), () => {})
  assert.deepEqual(empty.unbound(), [])
  assert.deepEqual(empty.report(), { patched: false, captured: 0 })
  empty.dispose()
})
