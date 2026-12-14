/**
 * 「新发现的类型默认拦截」的决策规则(纯函数):
 * - 只处理**没有记录**的新 kind,已经记录过的按记录走(策略改动不回改);
 * - 拦截记 off、放行记 on,两条分支都落记录——「已决策」本身就是配置;
 * - 判据与面板清单同一份:人类输入/回执/重试与本插件续轮消息不记录,已知两条通道不重复决策;
 * - 记录条数有上限,到上限后 fail-open(不再决策、放行)。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { CHANNEL_RECORD_LIMIT, decideNewChannels } from '../src/host/channel-decisions.ts'
import { AUTO_CONTINUE_SOURCE } from '../src/host/max-tokens-continue.ts'

const text = (value) => [{ type: 'text', text: value }]
const injected = (kind) => ({ role: 'user', source: { kind }, content: text(`${kind} 正文`) })

test('默认拦截:新类型记 off 并被本次请求拦下', () => {
  const profile = { channels: {}, autoBlockNewChannels: true }
  const messages = [injected('goal-round-driver'), { role: 'user', source: { kind: 'user' }, content: text('人类输入') }]
  const decisions = decideNewChannels(messages, profile)
  assert.deepEqual(decisions, [{ kind: 'goal-round-driver', state: 'off' }])
  assert.deepEqual(profile.channels, { 'goal-round-driver': 'off' })
})

test('默认放行:新类型记 on 且不拦', () => {
  const profile = { channels: {}, autoBlockNewChannels: false }
  const decisions = decideNewChannels([injected('goal-round-driver')], profile)
  assert.deepEqual(decisions, [{ kind: 'goal-round-driver', state: 'on' }])
  assert.deepEqual(profile.channels, { 'goal-round-driver': 'on' })
})

test('缺省(没有该字段)按放行处理,与旧状态一致', () => {
  const profile = { channels: {} }
  assert.deepEqual(decideNewChannels([injected('alpha')], profile), [{ kind: 'alpha', state: 'on' }])
})

test('已记录的 kind 不再决策:策略怎么改都以记录为准', () => {
  const blocked = { channels: { alpha: 'off' }, autoBlockNewChannels: false }
  assert.deepEqual(decideNewChannels([injected('alpha')], blocked), [])
  assert.deepEqual(blocked.channels, { alpha: 'off' })

  const allowed = { channels: { alpha: 'on' }, autoBlockNewChannels: true }
  assert.deepEqual(decideNewChannels([injected('alpha')], allowed), [])
  assert.deepEqual(allowed.channels, { alpha: 'on' })
})

test('人类输入/回执/重试与本插件续轮消息既不记录也不拦', () => {
  const profile = { channels: {}, autoBlockNewChannels: true }
  const decisions = decideNewChannels([
    { role: 'user', source: { kind: 'user' }, content: text('人类输入') },
    { role: 'user', source: { kind: 'user-approval' }, content: text('审批回执') },
    { role: 'user', source: { kind: 'user-question-reply' }, content: text('问答回执') },
    { role: 'user', source: { kind: 'retry' }, content: text('重试') },
    { role: 'user', source: { kind: AUTO_CONTINUE_SOURCE }, content: text('继续') },
    { role: 'assistant', source: { kind: 'model' }, content: text('模型回复') },
    // 没有文本正文的消息不在面板清单里,也不进决策。
    { role: 'user', source: { kind: 'empty-kind' }, content: [] },
  ], profile)
  assert.deepEqual(decisions, [])
  assert.deepEqual(profile.channels, {})
})

test('已知两条通道走专用卡,不在这里重复决策', () => {
  const profile = { channels: { timeContext: 'off' }, autoBlockNewChannels: true }
  const decisions = decideNewChannels([
    injected('agent-instructions'),
    injected('time-context'),
    injected('alpha'),
  ], profile)
  assert.deepEqual(decisions, [{ kind: 'alpha', state: 'off' }])
  assert.deepEqual(profile.channels, { timeContext: 'off', alpha: 'off' })
})

test('同一批里重复的 kind 只记一次', () => {
  const profile = { channels: {}, autoBlockNewChannels: true }
  const decisions = decideNewChannels([injected('alpha'), injected('alpha'), injected('beta')], profile)
  assert.deepEqual(decisions.map((entry) => entry.kind), ['alpha', 'beta'])
  assert.deepEqual(profile.channels, { alpha: 'off', beta: 'off' })
})

test('记录有上限:到上限后不再决策(放行),不会把整场对话滤空', () => {
  const channels = {}
  for (let index = 0; index < CHANNEL_RECORD_LIMIT; index += 1) channels[`kind-${index}`] = 'off'
  const profile = { channels, autoBlockNewChannels: true }
  const decisions = decideNewChannels([injected('late-kind')], profile)
  assert.deepEqual(decisions, [])
  assert.equal(Object.keys(profile.channels).length, CHANNEL_RECORD_LIMIT)
  assert.equal(profile.channels['late-kind'], undefined)
})

test('没有档位(不处理)时什么都不记', () => {
  assert.deepEqual(decideNewChannels([injected('alpha')], null), [])
  assert.deepEqual(decideNewChannels(injected('alpha'), { channels: {} }), [])
})

test('__proto__ 不进入通道表,也不产出无效决策', () => {
  const profile = { channels: {}, autoBlockNewChannels: true }
  assert.deepEqual(decideNewChannels([injected('__proto__')], profile), [])
  assert.deepEqual(profile.channels, {})
  assert.equal(Object.prototype.hasOwnProperty.call(profile.channels, '__proto__'), false)
})
