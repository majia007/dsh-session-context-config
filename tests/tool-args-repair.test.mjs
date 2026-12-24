/**
 * 工具调用参数「闭合双引号错位」修复回归。
 *
 * 纯修复只处理「闭合双引号提前落在末尾内容字符之前」这一种错位（如
 * `{"job_id": "pwsh-44a0aeb9c54447e"1}` → `{"job_id": "pwsh-44a0aeb9c54447e1"}`），
 * 修不成合法 JSON 对象就返回 null、让宿主原错误继续走；流变换覆盖 DeepSeek Messages
 * （block-end 带原始参数）与 pi-ai（出错调用不发 block-end，从 tool-call-delta 累积）。
 * 接线回归固定档位门控（根会话 / 显式指派子代理 / 未指派子代理）与 llm/stream 注册。
 */
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'
import { normalizeState } from '../src/host/state.ts'
import { repairMisplacedClosingQuote, repairToolArgumentStream } from '../src/host/tool-args-repair.ts'

async function collect(iterable) {
  const out = []
  for await (const item of iterable) out.push(item)
  return out
}

async function* streamOf(chunks) {
  for (const chunk of chunks) yield chunk
}

test('纯修复:闭合双引号提前落在末尾字符前（job_id 示例）', () => {
  const raw = '{"job_id": "pwsh-44a0aeb9c54447e"1}'
  assert.equal(repairMisplacedClosingQuote(raw), '{"job_id": "pwsh-44a0aeb9c54447e1"}')
})

test('纯修复:Windows 路径末尾字符落到引号之后（file_path 示例）', () => {
  const raw = String.raw`{"file_path": "D:\\workspace\\agent-space\\skills\\ui-design\\SKILL.m"d}`
  const fixed = repairMisplacedClosingQuote(raw)
  assert.equal(fixed, String.raw`{"file_path": "D:\\workspace\\agent-space\\skills\\ui-design\\SKILL.md"}`)
  assert.deepEqual(JSON.parse(fixed), { file_path: 'D:\\workspace\\agent-space\\skills\\ui-design\\SKILL.md' })
})

test('纯修复:多处错位、键与数组元素都按同一规则挪正', () => {
  assert.equal(
    repairMisplacedClosingQuote('{"a": "x"1, "b": "y"2}'),
    '{"a": "x1", "b": "y2"}',
  )
  assert.equal(repairMisplacedClosingQuote('{"a"b: 1}'), '{"ab": 1}')
  assert.equal(repairMisplacedClosingQuote('{"a": ["x"1]}'), '{"a": ["x1"]}')
})

test('纯修复:多行/带空白的 JSON 只挪引号,分隔符前的排版空白不吞进字符串', () => {
  assert.equal(
    repairMisplacedClosingQuote('{"job_id": "pwsh-44a0aeb9c54447e"1\n}'),
    '{"job_id": "pwsh-44a0aeb9c54447e1"\n}',
  )
  assert.equal(
    repairMisplacedClosingQuote('{"a": "x"1 }\n'),
    '{"a": "x1" }\n',
  )
})

test('纯修复:合法参数、其他错位与修不成合法对象的情况都不改写', () => {
  for (const raw of [
    '{}',
    '{"a":"x"}',
    String.raw`{"a":"x\\y"}`,
    String.raw`{"a":"he said \"hi\""}`,
    '{"a":"x}y"}',
  ]) {
    assert.equal(repairMisplacedClosingQuote(raw), null, raw)
  }
  for (const raw of [
    '[]',
    '{"a": [1]}',
    '{"a": "x" 1}',       // 引号后是空白 → 不当错位处理，保守原样
    '{"a": "unterminated',
    '',
  ]) {
    assert.equal(repairMisplacedClosingQuote(raw), null, raw)
  }
})

test('流变换:DeepSeek 形态改写 block-end 参数并把 INVALID_TOOL_ARGUMENTS 换成正常工具结束', async () => {
  const malformed = '{"job_id": "pwsh-44a0aeb9c54447e"1}'
  const input = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'job_output', argumentsDelta: '{"job_id": "pwsh-44a0aeb9c54447e"' },
    { type: 'tool-call-delta', index: 0, id: 'call_1', argumentsDelta: '1}' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_1', name: 'job_output', arguments: malformed } },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS', message: 'bad json' } } },
  ]
  const out = await collect(repairToolArgumentStream(streamOf(input)))
  assert.equal(out.length, input.length)
  assert.deepEqual(out[0], input[0])
  assert.deepEqual(out[1], input[1])
  assert.deepEqual(out[2], input[2])
  assert.deepEqual(out[3], {
    type: 'block-end',
    index: 0,
    block: { type: 'tool-call', id: 'call_1', name: 'job_output', arguments: '{"job_id": "pwsh-44a0aeb9c54447e1"}' },
  })
  assert.deepEqual(out[4], { type: 'finish', reason: { kind: 'tool-calls' } })
  // 不改写输入 chunk 本体，下游仍拿原对象。
  assert.equal(input[3].block.arguments, malformed)
})

test('流变换:pi-ai 形态冲刷未闭合工具调用的累积参数并补 block-end', async () => {
  const input = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'job_output', argumentsDelta: '{"job_id": "pwsh-44a0aeb9c54447e"' },
    { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'job_output', argumentsDelta: '1}' },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS', message: 'bad json' } } },
  ]
  const out = await collect(repairToolArgumentStream(streamOf(input)))
  assert.equal(out.length, input.length + 1)
  assert.deepEqual(out.slice(0, 3), input.slice(0, 3))
  assert.deepEqual(out[3], input[3], 'usage 顺序保持')
  assert.deepEqual(out[4], {
    type: 'block-end',
    index: 0,
    block: { type: 'tool-call', id: 'call_1', name: 'job_output', arguments: '{"job_id": "pwsh-44a0aeb9c54447e1"}' },
  })
  assert.deepEqual(out[5], { type: 'finish', reason: { kind: 'tool-calls' } })
})

test('流变换:多工具调用时已闭合的有效调用原样保留，只补出错的 pending 调用', async () => {
  const input = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'call_read', name: 'read', argumentsDelta: '{"file_path":"a.txt"}' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_read', name: 'read', arguments: '{"file_path":"a.txt"}' } },
    { type: 'block-start', index: 1, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 1, id: 'call_edit', name: 'edit', argumentsDelta: '{"path": "SKILL.m"' },
    { type: 'tool-call-delta', index: 1, argumentsDelta: 'd}' },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } },
  ]
  const out = await collect(repairToolArgumentStream(streamOf(input)))
  assert.deepEqual(out[2], input[2])
  assert.deepEqual(out[4], input[4])
  assert.deepEqual(out[5], input[5])
  assert.deepEqual(out[6], {
    type: 'block-end',
    index: 1,
    block: { type: 'tool-call', id: 'call_edit', name: 'edit', arguments: '{"path": "SKILL.md"}' },
  })
  assert.deepEqual(out[7], { type: 'finish', reason: { kind: 'tool-calls' } })
})

test('流变换:修不成合法对象、非对象参数或其它错误 finish 都原样放行', async () => {
  const invalidFinish = { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } }
  const badBlock = {
    type: 'block-end',
    index: 0,
    block: { type: 'tool-call', id: 'call_1', name: 'job_output', arguments: '[]' },
  }
  const deepseek = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'job_output', argumentsDelta: '[]' },
    badBlock,
    invalidFinish,
  ]
  assert.deepEqual(await collect(repairToolArgumentStream(streamOf(deepseek))), deepseek)

  const piai = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'tool-call-delta', index: 0, id: 'call_1', name: 'job_output', argumentsDelta: '[]' },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 } },
    invalidFinish,
  ]
  assert.deepEqual(await collect(repairToolArgumentStream(streamOf(piai))), piai)

  const otherError = { type: 'finish', reason: { kind: 'error', failure: { code: 'RATE_LIMIT' } } }
  const valid = [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_1', name: 'job_output', arguments: '{"job_id": "x"}' } },
    otherError,
  ]
  assert.deepEqual(await collect(repairToolArgumentStream(streamOf(valid))), valid)

  const normalFinish = { type: 'finish', reason: { kind: 'tool-calls' }, replayState: { response: { id: 'r' } } }
  const ok = await collect(repairToolArgumentStream(streamOf([normalFinish])))
  assert.equal(ok[0], normalFinish)
})

test('状态归一化:repairToolArgumentQuotes 缺省 false,只接受布尔 true', () => {
  const state = normalizeState({
    version: 6,
    profiles: [
      { id: 'a', repairToolArgumentQuotes: true },
      { id: 'b' },
      { id: 'c', repairToolArgumentQuotes: 'yes' },
    ],
  })
  assert.equal(state.profiles[0].repairToolArgumentQuotes, true)
  assert.equal(state.profiles[1].repairToolArgumentQuotes, false)
  assert.equal(state.profiles[2].repairToolArgumentQuotes, false)
})

/** 假宿主：只极简实现 apply 注册与监听所需的面；liveAgents 在 apply 后填入，避免装载补挂走到 applyTo。 */
function setup({ repair = true, origin, assigned = false } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'scc-toolargs-'))
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 6,
    lastUsedId: 'demo',
    profiles: [{
      id: 'demo', name: 'Demo', description: '',
      prompt: {}, contexts: {}, sections: {}, channels: {},
      groups: {}, servers: {}, tools: {}, summaries: {},
      baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
      repairToolArgumentQuotes: repair,
    }],
    sessions: origin === undefined ? { s1: 'demo' } : {},
    assignments: origin === 'subagent' && assigned ? { s1: 'demo' } : {},
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home

  const events = new Map()
  const liveAgents = []
  const session = { id: 's1', header: origin === undefined ? {} : { origin } }
  const agent = { id: 's1', sessionId: 's1', session }
  const ctx = {
    get(name) { return name === 'sessions' ? { get: () => null } : undefined },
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
    inject(_names, callback) { callback({ get: () => undefined, effect: () => () => {} }) },
    effect(fn) { const dispose = fn(); return typeof dispose === 'function' ? dispose : () => {} },
    tools: { register: () => () => {}, schemas: () => [], definitions: () => [], view: () => ({ restrictableNames: [] }) },
    agents: { list: () => liveAgents, get: (id) => liveAgents.find((item) => item.id === id), turnBoundaryOf: () => ({ lastTurn: 1 }) },
    systemPrompt: { section: () => () => {}, assemble: async () => ({ sections: [], contexts: [] }), refreshContext: (assembly) => assembly },
  }
  apply(ctx)
  liveAgents.push(agent)
  const hook = events.get('llm/stream')?.[0]
  assert.equal(typeof hook?.listener, 'function', '没有注册 llm/stream 监听器')

  return {
    hook,
    listener: hook.listener,
    cleanup() {
      if (previousHome === undefined) delete process.env.DSH_HOME
      else process.env.DSH_HOME = previousHome
    },
  }
}

function malformedChunks() {
  return [
    { type: 'block-start', index: 0, blockType: 'tool-call' },
    { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call_1', name: 'job_output', arguments: '{"job_id": "pwsh-44a0aeb9c54447e"1}' } },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'INVALID_TOOL_ARGUMENTS' } } },
  ]
}

async function runListener(t, options, chunks) {
  return collect(t.listener(options, () => streamOf(chunks)))
}

test('接线:根会话档位开启时在 llm/stream 上修复，且监听器带 global:true', async () => {
  const t = setup({ repair: true })
  try {
    assert.equal(t.hook.options?.global, true)
    const input = malformedChunks()
    const out = await runListener(t, { sessionId: 's1' }, input)
    assert.deepEqual(out[1].block.arguments, '{"job_id": "pwsh-44a0aeb9c54447e1"}')
    assert.deepEqual(out[2], { type: 'finish', reason: { kind: 'tool-calls' } })
  } finally {
    t.cleanup()
  }
})

test('接线:档位关闭、缺 sessionId 或未知会话都原样放行', async () => {
  const off = setup({ repair: false })
  try {
    const input = malformedChunks()
    assert.deepEqual(await runListener(off, { sessionId: 's1' }, input), input)
  } finally {
    off.cleanup()
  }
  const on = setup({ repair: true })
  try {
    const input = malformedChunks()
    assert.deepEqual(await runListener(on, {}, input), input)
    assert.deepEqual(await runListener(on, { sessionId: 'missing' }, input), input)
  } finally {
    on.cleanup()
  }
})

test('接线:显式指派的子代理按指派档位修复，未指派子代理不介入', async () => {
  const assigned = setup({ repair: true, origin: 'subagent', assigned: true })
  try {
    const out = await runListener(assigned, { sessionId: 's1' }, malformedChunks())
    assert.deepEqual(out[1].block.arguments, '{"job_id": "pwsh-44a0aeb9c54447e1"}')
    assert.deepEqual(out[2], { type: 'finish', reason: { kind: 'tool-calls' } })
  } finally {
    assigned.cleanup()
  }
  const unassigned = setup({ repair: true, origin: 'subagent', assigned: false })
  try {
    const input = malformedChunks()
    assert.deepEqual(await runListener(unassigned, { sessionId: 's1' }, input), input)
  } finally {
    unassigned.cleanup()
  }
})
