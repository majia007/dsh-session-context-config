/**
 * 工具来源解析的契约。
 *
 * 守的是「归属不能猜」这条线:命名约定与注册捕获各自给出什么、拿不到证据时返回
 * undefined(面板显示未识别)、卸载后拦截必须撤掉。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createSectionSources } from '../src/host/section-sources.ts'
import { SELF_PACKAGE, createSourceIndex } from '../src/host/sources.ts'

function fakeContext(service) {
  return {
    get(name) {
      return name === 'tools' ? service : undefined
    },
    // 没有 loader / pluginPackages:走 fiber 与 package.json 兜底。
    tools: service,
  }
}

test('来源:注册时按调用栈捕获包名,卸载后不再拦截', async () => {
  const calls = []
  const service = {
    register(definition) {
      calls.push(definition.name)
      return () => {}
    },
  }
  const notes = []
  const index = createSourceIndex(fakeContext(service), (source, error) => notes.push(`${source}: ${error}`))

  service.register({ name: 'demo_tool' })
  const source = index.resolve('demo_tool')
  assert.equal(source?.kind, 'plugin')
  // 调用栈落在本测试文件 → 反查到本仓库包名(缩成短名展示)。
  assert.equal(source?.label, 'dsh-session-context-config')
  assert.match(source?.detail ?? '', /@jia-tools\/dsh-session-context-config/)
  assert.equal(source?.evidence, 'registry')
  assert.deepEqual(calls, ['demo_tool'])

  index.dispose()
  service.register({ name: 'after_dispose' })
  assert.equal(index.resolve('after_dispose'), undefined)
  assert.deepEqual(notes, [])
})

test('来源:MCP 命名约定优先于插件归属', () => {
  const service = { register: () => () => {} }
  const index = createSourceIndex(fakeContext(service), () => {})
  assert.equal(index.resolve('mcp__github__search_issues')?.label, 'MCP · github')
  assert.equal(index.resolve('mcp__github__search_issues')?.evidence, 'mcp')
  assert.equal(index.resolve('mcp_connector_slack')?.label, 'MCP 连接器')
  index.dispose()
})

test('来源:没有任何证据时返回 undefined,不猜', async () => {
  const service = { register: () => () => {} }
  const index = createSourceIndex(fakeContext(service), () => {})
  await index.resolveMany([{ name: 'never_registered_tool' }])
  assert.equal(index.resolve('never_registered_tool'), undefined)
  assert.equal(index.report().patched, true)
  index.dispose()
})

test('来源:官方目录认得但实现包没装载时标为 DSH 内置', () => {
  const service = { register: () => () => {} }
  const index = createSourceIndex(fakeContext(service), () => {})
  const source = index.resolve('load_workspace_dependencies')
  assert.equal(source?.label, 'DSH 内置')
  assert.match(source?.detail ?? '', /dsh-tool-workspace-dependencies/)
  index.dispose()
})

/** 段来源测试用的假 ctx:只提供 systemPrompt 服务的原始实例。 */
function fakePromptContext(service) {
  return { get: (name) => (name === 'systemPrompt' ? service : undefined) }
}

/** 段来源测试用的来源桩:调用方包名可变,「工具提供方」集合固定。 */
function stubSources(toolPackages, caller) {
  return {
    callerPackage: () => caller.value,
    toolPackages: () => toolPackages,
  }
}

test('段来源:同包既提供工具又注册正文段、且未登记 → 报未登记配套段', () => {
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
  const index = createSectionSources(fakePromptContext(raw), stubSources(toolPackages, caller), (source, error) => notes.push(`${source}: ${error}`))
  const register = (name) => raw.section({ name })

  // 在成员表里 → 已登记,不报。
  register('team:policy')
  // 工具提供方 + 未登记 + 非豁免 → 报。
  caller.value = '@deepseek-ai/dsh-experimental-timeline'
  register('timeline:planning')
  // 模式驱动/混合内容 → 豁免。
  caller.value = '@deepseek-ai/dsh-plan-mode'
  register('plan:policy')
  caller.value = '@deepseek-ai/dsh-deliverable-file-references'
  register('ui:deliverable-file-references')
  // 包不提供工具 → 不是「工具说明书」的嫌疑人,不报。
  caller.value = '@deepseek-ai/dsh-harness-dev-context'
  register('harness:source')
  // 本插件自己的段(附加规则/人设影子)→ 不报。
  caller.value = SELF_PACKAGE
  register('session-context-config:contract')
  // 栈拿不到包名 → 宁缺一条告警,也不猜。
  caller.value = undefined
  register('third-party:unknown')

  assert.deepEqual(index.unbound(), [
    { section: 'timeline:planning', pkg: '@deepseek-ai/dsh-experimental-timeline' },
  ])
  // 自报告:拦截生效、记了 7 个段名(上面注册了 7 个不同名字);卸载后不再是已拦截状态。
  assert.deepEqual(index.report(), { patched: true, captured: 7 })
  assert.deepEqual(notes, [])
  index.dispose()
  assert.equal(index.report().patched, false)
})

test('段来源:卸载后不再记录,拦截装不上时静默退化', () => {
  // 宿主里 section 在原型上:撤销后自有属性必须删掉(否则留着一个只记录不生效的壳)。
  class FakePrompt {
    section() {
      return () => {}
    }
  }
  const raw = new FakePrompt()
  const caller = { value: '@deepseek-ai/dsh-experimental-timeline' }
  const toolPackages = new Set(['@deepseek-ai/dsh-experimental-timeline'])
  const index = createSectionSources(fakePromptContext(raw), stubSources(toolPackages, caller), () => {})
  raw.section({ name: 'timeline:planning' })
  assert.equal(index.unbound().length, 1)
  index.dispose()
  assert.equal(Object.hasOwn(raw, 'section'), false)

  // 自有属性(测试桩/未来实现)则必须写回原值,不能删。
  const own = { section: () => () => {} }
  const ownOriginal = own.section
  const ownIndex = createSectionSources(fakePromptContext(own), stubSources(toolPackages, caller), () => {})
  ownIndex.dispose()
  assert.equal(own.section, ownOriginal)

  // 没有 systemPrompt 服务时不抛、也没有告警项。
  const empty = createSectionSources({ get: () => undefined }, stubSources(toolPackages, caller), () => {})
  assert.deepEqual(empty.unbound(), [])
  // 没有 systemPrompt 服务 = 未拦截:必须如实自报告,面板据此提示「检测未生效」。
  assert.deepEqual(empty.report(), { patched: false, captured: 0 })
  empty.dispose()
})
