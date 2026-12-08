/**
 * 输出 token 上限后自动续轮的死循环防护:连续超长计数的记账规则。
 *
 * 口径(用户定案):内置上限 3;正常结束就清零;只有连续 3 次都因超长退出才停。
 * 即连续第 1、2 次超长续轮,第 3 次不续;中途任何非超长结束重置计数。
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createMaxTokensContinuation, MAX_TOKENS_REASON, MAX_TOKENS_STREAK_LIMIT } from '../src/host/max-tokens-continue.ts'

test('内置上限就是 3:连续第 1、2 次超长续轮,第 3 次停', () => {
  assert.equal(MAX_TOKENS_STREAK_LIMIT, 3)
  const tracker = createMaxTokensContinuation()
  const decisions = []
  for (let i = 0; i < 3; i += 1) decisions.push(tracker.observe('s1', MAX_TOKENS_REASON))
  assert.deepEqual(decisions.map((decision) => decision.continue), [true, true, false])
  assert.deepEqual(decisions.map((decision) => decision.streak), [1, 2, 3])
})

test('任何非超长结束都清零:正常完成后再超长又从 1 计、照常续轮', () => {
  const tracker = createMaxTokensContinuation()
  assert.equal(tracker.observe('s1', MAX_TOKENS_REASON).continue, true)
  assert.equal(tracker.observe('s1', MAX_TOKENS_REASON).continue, true)
  // 第三次是正常结束:中止连续计数,不续。
  assert.deepEqual(tracker.observe('s1', 'completed'), { continue: false, streak: 0 })
  // 清零后再超长按第 1 次处理,又续。
  assert.deepEqual(tracker.observe('s1', MAX_TOKENS_REASON), { continue: true, streak: 1 })
})

test('未知/缺 reason.kind 也当非超长,清零且不续(宁可少续)', () => {
  const tracker = createMaxTokensContinuation()
  tracker.observe('s1', MAX_TOKENS_REASON)
  assert.deepEqual(tracker.observe('s1', undefined), { continue: false, streak: 0 })
})

test('按会话独立计数;拿不到 sessionId 不记账、不续', () => {
  const tracker = createMaxTokensContinuation()
  assert.deepEqual(tracker.observe(null, MAX_TOKENS_REASON), { continue: false, streak: 0 })
  assert.equal(tracker.observe('a', MAX_TOKENS_REASON).continue, true)
  assert.equal(tracker.observe('a', MAX_TOKENS_REASON).continue, true)
  // b 会话从头计,不受 a 的两次影响。
  assert.deepEqual(tracker.observe('b', MAX_TOKENS_REASON), { continue: true, streak: 1 })
})

test('release / dispose 清掉计数(agent 释放与插件 teardown)', () => {
  const tracker = createMaxTokensContinuation()
  tracker.observe('s1', MAX_TOKENS_REASON)
  tracker.observe('s1', MAX_TOKENS_REASON)
  tracker.release('s1')
  assert.deepEqual(tracker.observe('s1', MAX_TOKENS_REASON), { continue: true, streak: 1 })
  tracker.observe('s2', MAX_TOKENS_REASON)
  tracker.observe('s2', MAX_TOKENS_REASON)
  tracker.dispose()
  assert.deepEqual(tracker.observe('s2', MAX_TOKENS_REASON), { continue: true, streak: 1 })
})
