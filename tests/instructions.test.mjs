/**
 * 已读工作区指令去重（profile.dedupeReadInstructions，默认关）回归。
 *
 * 宿主 agent-instructions 在文件触碰后会把同目录的 AGENTS.md 以
 * `Additional instructions from:` 再注入一次；模型此前若已用 read 整份读过同一份
 * 全文，这次注入就是重复的。开关开启后，本插件按「路径 + read 可见内容指纹」剔除它：
 * - 整份读取 = offset 从 1 起、没有再显式 limit 到部分行；完整覆盖全部行，或因单行/
 *   字节/行数上限只返回前段，都算整份读取意图；
 * - 行内截断（长行带 `... (line truncated to N chars)` 标记）不算没读完：比对注入
 *   正文时按同一上限重渲染长行；被上限截断时只比已读前段并要求总行数不变；
 * - 只删 Additional（新发现的同内容重复）；文件改动后的 Updated 与删除通知保留；
 * - 显式 limit/offset 只读一段、或失败时不记录；
 * - 有有效显式指派的子代理记录自己的 read 并剪同会话的重复注入；未指派子代理不记录也不剪；
 * - PTC 嵌套 read 不记录（模型看不到程序内部结果）；
 * - 可见内容变了（read 后文件被改）或未读尾部增删行时保留，宁可重复也不丢更新。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test from 'node:test'

import { apply } from '../src/index.ts'

const OPEN = '<system-reminder>'
const CLOSE = '</system-reminder>'
const TARGET = `pkg${sep}AGENTS.md`
const OTHER = `other${sep}AGENTS.md`

/** 按宿主动态注入的真实结构拼一个 Additional section。 */
function additional(path, body) {
  const directory = path.slice(0, path.lastIndexOf(sep))
  return `Additional instructions from: ${path}\n\nThese instructions apply to work under \`${directory}\`. Use them as guidance when relevant; more specific instructions take precedence. They do not override system, developer, or direct user instructions.\n\n${body}`
}

function reminder(...sections) {
  return `${OPEN}\n${sections.join('\n\n')}\n${CLOSE}`
}

function fakeHost() {
  const events = new Map()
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
    tools: {
      register: () => () => {},
      schemas: () => [],
      definitions: () => [],
      view: () => ({ restrictableNames: [] }),
    },
    agents: { list: () => [], roots: () => [], turnBoundaryOf: () => ({ lastTurn: 0 }) },
    systemPrompt: {
      section: () => () => {},
      assemble: async () => ({ sections: [], contexts: [] }),
      refreshContext: (assembly) => assembly,
    },
  }
  return { ctx, events }
}

function fakeAgent(cwd, origin) {
  const registrations = []
  const ctx = {
    on(name, listener, options) {
      const registration = { name, listener, options }
      registrations.push(registration)
      return () => {
        const index = registrations.indexOf(registration)
        if (index >= 0) registrations.splice(index, 1)
      }
    },
    tools: { restrict: () => () => {}, register: () => () => {} },
    systemPrompt: {
      section: () => () => {},
      context: () => () => {},
      getSectionOrder: () => 0,
      getContextOrder: () => 0,
    },
  }
  const header = origin === undefined ? { cwd } : { cwd, origin }
  const agent = { id: 's1', sessionId: 's1', session: { id: 's1', header }, ctx }
  return { agent, registrations }
}

function writeState(home, profile, assignments = {}) {
  writeFileSync(join(home, 'session-context-config.json'), JSON.stringify({
    version: 4,
    lastUsedId: 'demo',
    profiles: [{
      id: 'demo',
      name: 'Demo',
      description: '',
      prompt: {},
      contexts: {},
      sections: {},
      channels: {},
      groups: {},
      servers: {},
      tools: {},
      summaries: {},
      baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
      ...profile,
    }],
    sessions: { s1: 'demo' },
    assignments,
    baseline: { contract: false, cardReceipt: false, untrustedFiles: false },
  }))
}

/**
 * 写一份档位状态、装一次插件、触发一次 read 结果，再跑 pre-step 过滤器。
 * `readPath` 用相对项目根的路径（与宿主的 displayPath 同基准）。
 */
async function runStep({
  profileExtra = {},
  sections,
  readPath = null,
  readBody = '',
  readOffset = 1,
  coveredLines = null,
  readLineCap = null,
  readArgs = undefined,
  readParent = false,
  readError = false,
  readVisibility = 'none',
  origin = undefined,
  assignments = null,
}) {
  const root = mkdtempSync(join(tmpdir(), 'scc-read-instructions-'))
  // 项目根按宿主默认的 `.git` 标记识别；文件本身不必存在（判定只看内容摘要）。
  mkdirSync(join(root, '.git'))
  const home = mkdtempSync(join(tmpdir(), 'scc-read-instructions-home-'))
  writeState(home, profileExtra, assignments ?? {})
  const previousHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const { ctx, events } = fakeHost()
    apply(ctx)
    const { agent, registrations } = fakeAgent(root, origin)
    const created = events.get('agent/created')?.[0]?.listener
    assert.equal(typeof created, 'function')
    await created({ agent })
    if (readPath !== null) {
      // read 的结构化输出：offset/lines/totalLines 决定「整份读取」判定。readLineCap 模拟
      // read 对超长行的截断，coveredLines 模拟字节/行数上限只返回前段；readArgs 是传给
      // read 的原始参数（显式 limit/offset 会改变是否算整份读取）。
      // 与 read 的 totalLines 同口径：文件末尾的换行不额外算一行。
      const bodyLines = readBody === ''
        ? []
        : (readBody.endsWith('\n') ? readBody.slice(0, -1) : readBody).split('\n')
      const allLines = bodyLines.map((text, index) => ({ number: index + 1, text }))
      const windowLines = readOffset > 1 ? allLines.slice(readOffset - 1) : allLines
      const covered = coveredLines === null ? windowLines : windowLines.slice(0, Math.max(0, coveredLines))
      const lines = readLineCap === null
        ? covered
        : covered.map((line) => ({
          number: line.number,
          text: line.text.length > readLineCap
            ? `${line.text.substring(0, readLineCap)}... (line truncated to ${readLineCap} chars)`
            : line.text,
        }))
      const value = {
        path: join(root, readPath),
        offset: readOffset,
        lines,
        totalLines: allLines.length,
      }
      const hook = events.get('tools/result')?.[0]
      assert.equal(typeof hook?.listener, 'function', '应注册 tools/result 记录已读文件')
      hook.listener(
        {
          name: 'read',
          agent,
          ...(readArgs === undefined ? {} : { arguments: readArgs }),
          ...(readParent ? { parent: { token: Symbol('outer') } } : {}),
        },
        { isError: readError, value },
      )
      // 可见面里的读取证据：`visible` 复刻真实会话（read 结果还在 surface 上），
      // `compacted` 复刻压缩后（读取证据被摘要替换掉，只剩别的消息）。
      if (readVisibility !== 'none') {
        const event = readVisibility === 'visible'
          ? { type: 'tool/result', data: { message: { isError: readError }, meta: value } }
          : { type: 'assistant/message', data: {} }
        agent.session.surface = { nodes: [0] }
        agent.session.eventAt = (seq) => (seq === 0 ? event : undefined)
      }
    }
    const channel = registrations.find((entry) => entry.name === 'agent/pre-step')
      ?? events.get('agent/pre-step')?.[0]
    assert.ok(channel, '没有注册 agent/pre-step 过滤器')
    const result = await channel.listener({ agent }, async () => ({
      kind: 'enter',
      messages: [{
        role: 'user',
        source: { kind: 'agent-instructions' },
        content: [{ type: 'text', text: reminder(...sections) }],
      }],
    }))
    return result.messages
  } finally {
    if (previousHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = previousHome
  }
}

function textOf(messages) {
  return messages[0]?.content?.[0]?.text ?? ''
}

test('默认（字段缺省）：完整 read 过同一份指令，宿主再注入仍保留', async () => {
  const messages = await runStep({
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
  })
  assert.equal(messages.length, 1)
  assert.equal(textOf(messages).includes(`Additional instructions from: ${TARGET}`), true)
})

test('开启：与已读内容相同的 Additional 被剔除，其它文件与 Updated 保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [
      additional(TARGET, 'rule one'),
      additional(OTHER, 'other rule'),
      `Updated instructions from: ${TARGET}\n\nThis file changed after it was loaded. Use the following content instead of the previously loaded instructions from this file.\n\nrule one`,
    ],
    readPath: TARGET,
    readBody: 'rule one',
  })
  assert.equal(messages.length, 1)
  const body = textOf(messages)
  assert.equal(body.includes(`Additional instructions from: ${TARGET}`), false, '已读文件不应再注入')
  assert.equal(body.includes(`Additional instructions from: ${OTHER}`), true, '没读过的文件照常注入')
  assert.equal(body.includes('Updated instructions from: '), true, '文件改动后的更新必须保留')
})

test('开启：整条消息的 section 都被读过时，消息整体不进入请求', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
  })
  assert.deepEqual(messages, [])
})

test('开启：read 之后文件内容变了（摘要不同），注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'new rule')],
    readPath: TARGET,
    readBody: 'old rule',
  })
  assert.equal(messages.length, 1)
})

test('开启：显式 limit 只读一段不算整份读取，注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one\nrule two')],
    readPath: TARGET,
    readBody: 'rule one\nrule two',
    coveredLines: 1,
    readArgs: { file_path: TARGET, limit: 1 },
  })
  assert.equal(messages.length, 1)
})

test('开启：offset 不是从第 1 行开始不算整份读取，注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one\nrule two')],
    readPath: TARGET,
    readBody: 'rule one\nrule two',
    readOffset: 2,
    coveredLines: 1,
    readArgs: { file_path: TARGET, offset: 2 },
  })
  assert.equal(messages.length, 1)
})

test('开启：read 把超长行截断时仍算整份读取，按同一上限重渲染后剔除注入', async () => {
  const longLine = '长'.repeat(2200)
  const body = `# AGENTS.md\n\n${longLine}\n\ntail`
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, body)],
    readPath: TARGET,
    readBody: body,
    readLineCap: 2000,
  })
  assert.deepEqual(messages, [])
})

test('开启：字节上限只返回前段时按已读前段比对（CRLF 注入正文也匹配）', async () => {
  // 复刻真实场景：文件 259 行、含 2195 字符长行、CRLF；read 第 3 行截到 2000 字符，
  // 且被 50KB 字节上限截在 235/259 行；宿主下一步注入完整 AGENTS.md。
  const longLine = 'L'.repeat(2195)
  const fileLines = Array.from({ length: 259 }, (_, index) => (index === 2 ? longLine : `line ${index + 1}`))
    const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, `${fileLines.join('\r\n')}\r\n`)],
    readPath: TARGET,
    readBody: `${fileLines.join('\n')}\n`,
    coveredLines: 235,
    readLineCap: 2000,
  })
  assert.deepEqual(messages, [])
})

test('开启：文件以换行结尾时不把末尾换行算成额外一行，完整读取仍剔除注入', async () => {
  const readBody = 'rule one\nrule two\n'
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, readBody)],
    readPath: TARGET,
    readBody,
  })
  assert.deepEqual(messages, [])
})

test('开启：字节上限截断时未读尾部增删行，注入保留', async () => {
  const fileLines = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`)
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, [...fileLines, 'tail added later'].join('\n'))],
    readPath: TARGET,
    readBody: fileLines.join('\n'),
    coveredLines: 4,
  })
  assert.equal(messages.length, 1)
})

test('开启：读取证据仍可见时剪枝，压缩掉读取证据后照常注入', async () => {
  const base = {
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
  }
  const visible = await runStep({ ...base, readVisibility: 'visible' })
  assert.deepEqual(visible, [])
  const compacted = await runStep({ ...base, readVisibility: 'compacted' })
  assert.equal(compacted.length, 1)
  assert.equal(textOf(compacted).includes(`Additional instructions from: ${TARGET}`), true)
})

test('开启：read 没返回任何行（lines 为空）不算整份读取，注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one\nrule two',
    coveredLines: 0,
  })
  assert.equal(messages.length, 1)
})

test('开启：字节上限截断时已读前段内容变了，注入保留', async () => {
  const fileLines = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`)
  const changed = [...fileLines]
  changed[1] = 'line 2 changed'
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, changed.join('\n'))],
    readPath: TARGET,
    readBody: fileLines.join('\n'),
    coveredLines: 4,
  })
  assert.equal(messages.length, 1)
})

test('开启：显式 limit 覆盖到文件末尾但被字节上限截断时仍不算显式只读一段', async () => {
  const fileLines = Array.from({ length: 6 }, (_, index) => `line ${index + 1}`)
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, fileLines.join('\n'))],
    readPath: TARGET,
    readBody: fileLines.join('\n'),
    coveredLines: 4,
    readArgs: { file_path: TARGET, limit: 6 },
  })
  assert.deepEqual(messages, [])
})

test('开启：多个 Additional 段里已读的被剔除、未读的保留', async () => {
  const longLine = 'L'.repeat(2195)
  const fileLines = Array.from({ length: 12 }, (_, index) => (index === 2 ? longLine : `line ${index + 1}`))
  const readBody = fileLines.join('\n')
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [
      additional(TARGET, fileLines.join('\n')),
      additional(OTHER, 'other rule'),
    ],
    readPath: TARGET,
    readBody,
    coveredLines: 8,
    readLineCap: 2000,
  })
  assert.equal(messages.length, 1)
  const body = textOf(messages)
  assert.equal(body.includes(`Additional instructions from: ${TARGET}`), false, '已读文件不应再注入')
  assert.equal(body.includes(`Additional instructions from: ${OTHER}`), true, '没读过的文件照常注入')
})

test('开启：正文里的 </system-reminder> 被宿主转义后仍能匹配并剔除', async () => {
  const body = '规则：框架闭合标签写成 `</system-reminder>`，正文里出现时要转义。'
  const escaped = body.replaceAll('</system-reminder>', '<\\/system-reminder>')
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, escaped)],
    readPath: TARGET,
    readBody: body,
  })
  assert.deepEqual(messages, [])
})

test('开启：失败的 read 不记录，注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
    readError: true,
  })
  assert.equal(messages.length, 1)
})

test('开启：PTC 嵌套 read 不记录，注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
    readParent: true,
  })
  assert.equal(messages.length, 1)
})

test('开启：子代理自己的 read 不记录，父会话注入保留', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
    origin: 'subagent',
  })
  assert.equal(messages.length, 1)
})

test('开启：有有效显式指派的子代理记录自己的 read，并剔除同会话的 Additional 注入', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    assignments: { s1: 'demo' },
    sections: [additional(TARGET, 'rule one')],
    readPath: TARGET,
    readBody: 'rule one',
    origin: 'subagent',
  })
  assert.deepEqual(messages, [])
})

test('开启：未指派或指派指向已删档位的子代理不记录也不剪', async () => {
  for (const assignments of [null, { s1: 'ghost-profile' }]) {
    const messages = await runStep({
      profileExtra: { dedupeReadInstructions: true },
      assignments,
      sections: [additional(TARGET, 'rule one')],
      readPath: TARGET,
      readBody: 'rule one',
      origin: 'subagent',
    })
    assert.equal(messages.length, 1)
    assert.equal(textOf(messages).includes(`Additional instructions from: ${TARGET}`), true)
  }
})

test('开启：基线 Instructions from 段不受影响', async () => {
  const messages = await runStep({
    profileExtra: { dedupeReadInstructions: true },
    sections: [`Instructions from: ${TARGET}\n\nrule one`],
    readPath: TARGET,
    readBody: 'rule one',
  })
  assert.equal(messages.length, 1)
  assert.equal(textOf(messages).includes(`Instructions from: ${TARGET}`), true)
})
