/**
 * 基线层测试：normalizeBaseline、baselineSections 结构不变量、环境事实格式与真实 git 探测。
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  BASELINE_DEFAULTS,
  BASELINE_SECTIONS,
  BASELINE_SECTION_NAME,
  BASELINE_TEXT,
  baselineSections,
  normalizeBaseline,
} from '../src/baseline.ts'
import { clearGitCache, environmentFactsText, probeGit } from '../src/host/environment-facts.ts'

const tempDir = (prefix) => mkdtempSync(join(tmpdir(), prefix))

function realGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    timeout: 5000,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('normalizeBaseline: 默认全关、坏类型忽略、长度截断、丢弃旧 inCompletePrompt', () => {
  assert.deepEqual(normalizeBaseline(undefined), { ...BASELINE_DEFAULTS, customText: '' })
  assert.equal(normalizeBaseline({ contract: 'off', cardReceipt: 1, customText: 42 }).contract, false)
  assert.equal(normalizeBaseline({ cardReceipt: 1 }).cardReceipt, false)
  assert.equal(normalizeBaseline({ customText: 42 }).customText, '')
  assert.equal(normalizeBaseline({ customText: 'x'.repeat(30000) }).customText.length, 20000)
  assert.equal(Object.hasOwn(BASELINE_DEFAULTS, 'inCompletePrompt'), false)
  assert.equal(Object.hasOwn(normalizeBaseline({ inCompletePrompt: false }), 'inCompletePrompt'), false)
})

test('BASELINE_TEXT 结构不变量: H2 由 label 派生，且不含本机用户路径', () => {
  for (const section of BASELINE_SECTIONS) {
    const text = BASELINE_TEXT[section.key]
    assert.equal(text.split('\n')[0], `## ${section.label}`)
    assert.equal(text.includes(homedir()), false, `${section.key} 不得含本机 homedir`)
  }
  assert.doesNotMatch(BASELINE_TEXT.contract, /[A-Za-z]:\\|\/Users\/|\/home\//)
})

test('baselineSections: 按开关启停、interpolate:false、自定义文本与 order>10200 递增唯一', () => {
  const allOff = baselineSections(() => ({ ...BASELINE_DEFAULTS }))
  for (const key of Object.keys(BASELINE_TEXT)) {
    assert.equal(allOff.find((s) => s.name === BASELINE_SECTION_NAME[key])?.text(), '')
  }

  let baseline = {
    ...BASELINE_DEFAULTS,
    ...Object.fromEntries(BASELINE_SECTIONS.map((s) => [s.key, true])),
    custom: false,
    customText: 'line one\nline two',
  }
  const sections = baselineSections(() => baseline)
  assert.equal(sections.length, BASELINE_SECTIONS.length + 1)
  for (const s of sections) assert.equal(s.interpolate, false)
  assert.equal(sections[0].text(), BASELINE_TEXT.contract)
  baseline = { ...baseline, contract: false }
  assert.equal(sections[0].text(), '')

  const custom = sections.find((s) => s.name === 'session-context-config:custom-text')
  assert.equal(custom?.text(), '')
  baseline = { ...baseline, custom: true }
  assert.equal(custom?.text(), 'line one\nline two')
  baseline = { ...baseline, customText: '  \n\t ' }
  assert.equal(custom?.text(), '')

  const orders = sections.map((s) => s.order)
  assert.deepEqual(orders.slice().sort((a, b) => a - b), orders)
  assert.equal(new Set(orders).size, orders.length)
  for (const order of orders) assert.ok(order > 10200)
})

test('environmentFactsText: 仓库/脏/非仓库/探测失败/null', () => {
  const base = { platform: 'win32', osType: 'Windows_NT', osRelease: '10.0.26200', shell: 'pwsh' }
  const repo = environmentFactsText({ ...base, git: { kind: 'repo', branch: 'main', dirty: false } })
  assert.match(repo, /platform: win32 \(Windows_NT 10\.0\.26200\)/)
  assert.match(repo, /shell: pwsh/)
  assert.match(repo, /repository on branch main, working tree clean/)
  assert.doesNotMatch(repo, /[A-Za-z]:\\/)
  assert.match(environmentFactsText({ ...base, git: { kind: 'repo', branch: 'main', dirty: true } }), /dirty/)
  assert.match(environmentFactsText({ ...base, git: { kind: 'none' } }), /not a git repository/)
  assert.match(environmentFactsText({ ...base, git: { kind: 'unknown', reason: 'git timed out' } }), /unknown \(git timed out\)/)
  assert.equal(environmentFactsText(null), '')
})

test('probeGit: 真实仓库、普通目录、失败降级、缓存命中与脏标记边界', () => {
  clearGitCache()
  const repo = tempDir('scc-repo-')
  const plain = tempDir('scc-plain-')
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(join(repo, 'tracked.txt'), 'a', 'utf8')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'add'], { cwd: repo, stdio: 'ignore' })

    const clean = probeGit(repo, realGit)
    assert.deepEqual(clean, { kind: 'repo', branch: 'main', dirty: false })
    assert.equal(probeGit(plain, realGit).kind, 'none')

    // 已跟踪改动计脏，未跟踪文件不计脏
    clearGitCache()
    writeFileSync(join(repo, 'tracked.txt'), 'b', 'utf8')
    assert.equal(probeGit(repo, realGit).dirty, true)
    clearGitCache()
    execFileSync('git', ['checkout', '--', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(join(repo, 'untracked.txt'), 'c', 'utf8')
    assert.equal(probeGit(repo, realGit).dirty, false)

    // 缓存命中不重复调用
    clearGitCache()
    let calls = 0
    const run = () => { calls += 1; return '## main\n' }
    probeGit(plain, run)
    probeGit(plain, run)
    assert.equal(calls, 1)

    // 缺失 / 超时 / 其它错误均降级 unknown
    clearGitCache()
    assert.deepEqual(probeGit(plain, () => { throw Object.assign(new Error('no git'), { code: 'ENOENT' }) }), { kind: 'unknown', reason: 'git is not installed' })
    clearGitCache()
    assert.deepEqual(probeGit(plain, () => { throw Object.assign(new Error('slow'), { killed: true }) }), { kind: 'unknown', reason: 'git timed out' })
    clearGitCache()
    assert.equal(probeGit(plain, () => { throw Object.assign(new Error('boom'), { status: 1 }) }).kind, 'unknown')
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(plain, { recursive: true, force: true })
  }
})
