/**
 * 已读工作区指令去重（createReadInstructionTracker / pruneReadInstructions / pruneInstructionMessages）纯逻辑回归。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import test, { after } from 'node:test'

import {
  createReadInstructionTracker,
  pruneInstructionMessages,
  pruneReadInstructions,
} from '../src/host/instructions.ts'

const OPEN = '<system-reminder>'
const CLOSE = '</system-reminder>'
const TARGET = `pkg${sep}AGENTS.md`
const OTHER = `other${sep}AGENTS.md`

const ROOT = mkdtempSync(join(tmpdir(), 'scc-read-instructions-'))
mkdirSync(join(ROOT, '.git'))
after(() => rmSync(ROOT, { recursive: true, force: true }))

const kit = {
  sessionOf: (agent) => agent?.session ?? null,
  sessionIdOf: (agent) => agent?.sessionId ?? agent?.session?.id ?? null,
  isRootAgent: (agent) => (agent?.session?.header?.origin ?? null) !== 'subagent',
}

function additional(path, body) {
  const directory = path.slice(0, path.lastIndexOf(sep))
  return `Additional instructions from: ${path}\n\nThese instructions apply to work under \`${directory}\`. Use them as guidance when relevant; more specific instructions take precedence. They do not override system, developer, or direct user instructions.\n\n${body}`
}

function reminder(...sections) {
  return `${OPEN}\n${sections.join('\n\n')}\n${CLOSE}`
}

function makeAgent(origin) {
  const header = origin === undefined ? { cwd: ROOT } : { cwd: ROOT, origin }
  return { id: 's1', sessionId: 's1', session: { id: 's1', header } }
}

function buildReadValue(readPath, readBody, { offset = 1, coveredLines = null, lineCap = null } = {}) {
  const bodyLines = readBody === ''
    ? []
    : (readBody.endsWith('\n') ? readBody.slice(0, -1) : readBody).split('\n')
  const allLines = bodyLines.map((text, index) => ({ number: index + 1, text }))
  const windowLines = offset > 1 ? allLines.slice(offset - 1) : allLines
  const covered = coveredLines === null ? windowLines : windowLines.slice(0, Math.max(0, coveredLines))
  const lines = lineCap === null
    ? covered
    : covered.map((line) => ({
      number: line.number,
      text: line.text.length > lineCap
        ? `${line.text.substring(0, lineCap)}... (line truncated to ${lineCap} chars)`
        : line.text,
    }))
  return { path: join(ROOT, readPath), offset, lines, totalLines: allLines.length }
}

function runPrune({
  sections,
  readPath = TARGET,
  readBody = '',
  offset = 1,
  coveredLines = null,
  lineCap = null,
  readArgs = undefined,
  readParent = false,
  readError = false,
  visibility = 'none',
  origin = undefined,
  canTrack = undefined,
}) {
  const tracker = createReadInstructionTracker(kit, () => {}, canTrack)
  const agent = makeAgent(origin)
  if (readPath !== null) {
    const value = buildReadValue(readPath, readBody, { offset, coveredLines, lineCap })
    tracker.observe(
      {
        name: 'read',
        agent,
        ...(readArgs === undefined ? {} : { arguments: readArgs }),
        ...(readParent ? { parent: { token: Symbol('outer') } } : {}),
      },
      { isError: readError, value },
    )
    if (visibility !== 'none') {
      const event = visibility === 'visible'
        ? { type: 'tool/result', data: { message: { isError: readError }, meta: value } }
        : { type: 'assistant/message', data: {} }
      agent.session.surface = { nodes: [0] }
      agent.session.eventAt = (seq) => (seq === 0 ? event : undefined)
    }
  }
  return pruneInstructionMessages(
    [{ role: 'user', source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: reminder(...sections) }] }],
    agent,
    tracker,
    kit,
  )
}

const textOf = (messages) => messages[0]?.content?.[0]?.text ?? ''

test('已读 Additional 剔除，其它文件、Updated 与基线 Instructions from 保留', () => {
  const mixed = runPrune({
    sections: [
      additional(TARGET, 'rule one'),
      additional(OTHER, 'other rule'),
      `Updated instructions from: ${TARGET}\n\nThis file changed after it was loaded.\n\nrule one`,
    ],
    readBody: 'rule one',
  })
  assert.equal(mixed.length, 1)
  assert.equal(textOf(mixed).includes(`Additional instructions from: ${TARGET}`), false)
  assert.equal(textOf(mixed).includes(`Additional instructions from: ${OTHER}`), true)
  assert.equal(textOf(mixed).includes('Updated instructions from: '), true)

  const baseline = runPrune({
    sections: [`Instructions from: ${TARGET}\n\nrule one`],
    readBody: 'rule one',
  })
  assert.equal(baseline.length, 1)
  assert.equal(textOf(baseline).includes(`Instructions from: ${TARGET}`), true)
})

test('全部 section 都被剔除时整条消息移除；内容变化或未读过时保留', () => {
  assert.deepEqual(runPrune({ sections: [additional(TARGET, 'rule one')], readBody: 'rule one' }), [])
  assert.equal(runPrune({ sections: [additional(TARGET, 'new rule')], readBody: 'old rule' }).length, 1)
  // 末尾换行不额外算一行。
  const withTrailingNl = 'rule one\nrule two\n'
  assert.deepEqual(runPrune({ sections: [additional(TARGET, withTrailingNl)], readBody: withTrailingNl }), [])
})

test('显式 limit / offset > 1 / 空行 / isError / PTC 嵌套 read 不记录', () => {
  const twoLines = 'rule one\nrule two'
  assert.equal(runPrune({ sections: [additional(TARGET, twoLines)], readBody: twoLines, coveredLines: 1, readArgs: { limit: 1 } }).length, 1)
  assert.equal(runPrune({ sections: [additional(TARGET, twoLines)], readBody: twoLines, offset: 2, coveredLines: 1, readArgs: { offset: 2 } }).length, 1)
  assert.equal(runPrune({ sections: [additional(TARGET, twoLines)], readBody: twoLines, coveredLines: 0 }).length, 1)
  assert.equal(runPrune({ sections: [additional(TARGET, 'rule one')], readBody: 'rule one', readError: true }).length, 1)
  assert.equal(runPrune({ sections: [additional(TARGET, 'rule one')], readBody: 'rule one', readParent: true }).length, 1)
})

test('长行 2000 字符截断与字节上限前段（含 CRLF、显式大 limit、多段混合）按可见窗口匹配', () => {
  const longLine = 'L'.repeat(2195)
  const fileLines = Array.from({ length: 259 }, (_, index) => (index === 2 ? longLine : `line ${index + 1}`))
  // 完整长行截断
  assert.deepEqual(
    runPrune({ sections: [additional(TARGET, `# AGENTS.md\n\n${longLine}\n\ntail`)], readBody: `# AGENTS.md\n\n${longLine}\n\ntail`, lineCap: 2000 }),
    [],
  )
  // 字节上限 + 长行 + CRLF
  assert.deepEqual(
    runPrune({
      sections: [additional(TARGET, `${fileLines.join('\r\n')}\r\n`)],
      readBody: `${fileLines.join('\n')}\n`,
      coveredLines: 235,
      lineCap: 2000,
    }),
    [],
  )
  // 显式 limit >= totalLines 仍算整份读取意图
  const six = Array.from({ length: 6 }, (_, i) => `line ${i + 1}`)
  assert.deepEqual(
    runPrune({ sections: [additional(TARGET, six.join('\n'))], readBody: six.join('\n'), coveredLines: 4, readArgs: { limit: 6 } }),
    [],
  )
  // 字节上限下未读尾部增行或已读前段改动 → 保留注入
  assert.equal(
    runPrune({ sections: [additional(TARGET, [...six, 'extra'].join('\n'))], readBody: six.join('\n'), coveredLines: 4 }).length,
    1,
  )
  const changed = [...six]
  changed[1] = 'line 2 changed'
  assert.equal(
    runPrune({ sections: [additional(TARGET, changed.join('\n'))], readBody: six.join('\n'), coveredLines: 4 }).length,
    1,
  )
  // 多段里只删已读那段
  const partial = runPrune({
    sections: [additional(TARGET, six.join('\n')), additional(OTHER, 'other')],
    readBody: six.join('\n'),
    coveredLines: 4,
  })
  assert.equal(partial.length, 1)
  assert.equal(textOf(partial).includes(TARGET), false)
  assert.equal(textOf(partial).includes(OTHER), true)
})

test('</system-reminder> 转义还原后仍匹配', () => {
  const body = '规则：标签写成 `</system-reminder>` 时会转义。'
  const escaped = body.replaceAll('</system-reminder>', '<\\/system-reminder>')
  assert.deepEqual(runPrune({ sections: [additional(TARGET, escaped)], readBody: body }), [])
})

test('压缩失效：surface.nodes 含 read 证据时剪枝，被压缩移出后保留注入', () => {
  const base = { sections: [additional(TARGET, 'rule one')], readBody: 'rule one' }
  assert.deepEqual(runPrune({ ...base, visibility: 'visible' }), [])
  const compacted = runPrune({ ...base, visibility: 'compacted' })
  assert.equal(compacted.length, 1)
  assert.equal(textOf(compacted).includes(TARGET), true)
})

test('canTrack 门控：默认跳过子代理，显式放行时记录并剪枝', () => {
  const base = { sections: [additional(TARGET, 'rule one')], readBody: 'rule one', origin: 'subagent' }
  assert.equal(runPrune(base).length, 1)
  assert.deepEqual(runPrune({ ...base, canTrack: () => true }), [])
})

test('pruneReadInstructions: 非 system-reminder 框架原样透传', () => {
  const plain = 'plain text without reminder frame'
  assert.equal(pruneReadInstructions(plain, () => undefined), plain)
})
