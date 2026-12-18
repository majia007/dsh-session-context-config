/**
 * 基线层测试：只测纯函数与真实 git 探测，不启动 Harness 运行时。
 *
 * 为什么要能在运行时之外测：契约文本、环境事实格式与 complete 合并规则是这段能力的
 * 全部产出；把它们钉住，才能在改装配逻辑时不悄悄改掉模型看到的字。
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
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

function tempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix))
}

/**
 * 真实 git 用例用宽松超时：600ms 是运行时探测的降级上限（不阻塞会话创建），
 * 不是测试机启动 git 的预算——拿它当断言条件会让用例随机器负载变红。
 */
function realGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    timeout: 5000,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

test('默认:六段全关、自定义文本为空;缺字段回落,非布尔/非字符串被忽略', () => {
  assert.deepEqual(normalizeBaseline(undefined), { ...BASELINE_DEFAULTS, customText: '' })
  assert.deepEqual(normalizeBaseline({ contract: false }), { ...BASELINE_DEFAULTS, contract: false, customText: '' })
  assert.equal(normalizeBaseline({ contract: 'off' }).contract, false)
  assert.equal(normalizeBaseline({ contextBudget: 'off' }).contextBudget, false)
  assert.equal(normalizeBaseline({ cardReceipt: 1 }).cardReceipt, false)
  assert.equal(normalizeBaseline({ requestDiscipline: 'off' }).requestDiscipline, false)
  assert.equal(normalizeBaseline({ toolOutputDiscipline: 1 }).toolOutputDiscipline, false)
  assert.equal(normalizeBaseline({ customText: 42 }).customText, '')
  assert.equal(normalizeBaseline({ customText: 'x'.repeat(30000) }).customText.length, 20000)
})

test('显式勾开才注入：全关时六段固定文本都为空', () => {
  const sections = baselineSections(() => ({ ...BASELINE_DEFAULTS }))
  for (const key of Object.keys(BASELINE_TEXT)) {
    const section = sections.find((entry) => entry.name === BASELINE_SECTION_NAME[key])
    assert.equal(section?.text(), '', `${key} 默认关闭`)
  }
})

test('契约覆盖实证、指令遵循、修改授权、交付自查、如实汇报等硬规则，且不含本机路径或用户名', () => {
  const contract = BASELINE_TEXT.contract
  assert.match(contract, /未知即实证，严禁猜测/)
  assert.match(contract, /指令逐项执行/)
  assert.match(contract, /修改需明确授权/)
  assert.match(contract, /动手前先读约束/)
  assert.match(contract, /交付即自查/)
  assert.match(contract, /如实汇报/)
  assert.match(contract, /刚写完或刚改过的文件不回读/)
  assert.match(contract, /<system-reminder>/)
  assert.doesNotMatch(contract, /[A-Za-z]:\\|\/Users\/|\/home\//)
  assert.ok(!contract.includes(homedir()))
})

test('不可信文件规则含隔离目录、参数传路径、隔离模式读取，不写解释器版本细节', () => {
  const text = BASELINE_TEXT.untrustedFiles
  assert.match(text, /新空目录/)
  assert.match(text, /作为参数传给解释器/)
  assert.match(text, /python -I/)
  assert.match(text, /隔离模式/)
  assert.match(text, /json\.py/)
  assert.match(text, /不取代它/)
  // 版本相关的具体选项会随发行版失真（-P 在旧版本直接报错），不写进规则。
  assert.doesNotMatch(text, /早于 3\.11/)
  assert.doesNotMatch(text, /-P/)
})

test('卡片回执只限制成功回执，失败仍要细节', () => {
  assert.match(BASELINE_TEXT.cardReceipt, /一句话确认/)
  assert.match(BASELINE_TEXT.cardReceipt, /失败细节不受此限/)
})

test('请求纪律：先定性 / 按类型 / 拿到即答 / 禁止拖延 / 仅两种例外 / 疑问不代改 / 延伸后置', () => {
  const text = BASELINE_TEXT.requestDiscipline
  assert.match(text, /^## 请求纪律\n\n/)
  assert.match(text, /分则（更严）/)
  for (const keyword of ['先定性', '按类型动手', '拿到即答', '禁止拖延理由', '仅两种例外', '疑问不代改', '延伸后置']) {
    assert.ok(text.includes(keyword), `请求纪律缺少「${keyword}」`)
  }
})

test('工具与输出纪律：工具批次 / 不重读 / 参数与命令 / 实证 / 汇报与输出 / 排查与子代理 / Git', () => {
  const text = BASELINE_TEXT.toolOutputDiscipline
  assert.match(text, /^## 工具与输出纪律\n\n/)
  for (const keyword of ['工具批次', '不重读', '参数与命令', '实证', '汇报与输出', '排查、边界与子代理', 'Git']) {
    assert.ok(text.includes(keyword), `工具与输出纪律缺少「${keyword}」`)
  }
  assert.match(text, /\$env:TEMP/)
  assert.ok(text.includes('`C:\\Temp`'), '保留完整 Windows 临时路径示例')
  assert.match(text, /git push/)
})

test('每段正文的 H2 由面板 label 派生，两处标题不会漂', () => {
  for (const section of BASELINE_SECTIONS) {
    assert.equal(BASELINE_TEXT[section.key].split('\n')[0], `## ${section.label}`)
  }
})

test('上下文与长任务：声明自动压缩、禁止为省上下文缩工、用临时目录计划文件续接', () => {
  const text = BASELINE_TEXT.contextBudget
  assert.match(text, /自动压缩较早历史/)
  assert.match(text, /不必为省上下文缩减范围或跳过验证/)
  assert.match(text, /系统临时目录/)
  assert.match(text, /\$env:TEMP/)
  assert.match(text, /带时间戳/)
  assert.match(text, /压缩后先读它/)
  // 触发条件是「上下文已高 + 后面还有很多活」双条件,小任务不该建文件。
  assert.match(text, /上下文已占用较多、且后面还有大量任务时才写计划文件/)
  assert.match(text, /小任务不建/)
  // 不描述压缩后保留了什么:模型会去验证这个细节,反而偏离当前任务。
  assert.doesNotMatch(text, /摘要替换原文|只留最近一段/)
  // 文件名必须带唯一性规则:只写死一个名字会让并行会话互相覆盖。
  assert.doesNotMatch(text, /`dsh-plan\.md`/)
  // 这段是行为提醒、不是手册:超过约 260 字符就该拆条精简,别让它长回去。
  assert.ok(text.length <= 260, `上下文段过长了（${text.length} 字符）`)
})

test('段按开关返回文本，关闭时为空串（装配层丢弃空段）', () => {
  const allOn = () => ({
    ...BASELINE_DEFAULTS,
    ...Object.fromEntries(BASELINE_SECTIONS.map((section) => [section.key, true])),
    custom: false,
    customText: '',
  })
  let baseline = allOn()
  const sections = baselineSections(() => baseline)
  assert.equal(sections.length, BASELINE_SECTIONS.length + 1)
  for (const section of sections) assert.equal(section.interpolate, false)
  // 表内顺序即注入顺序：第一段是工作契约，最后一段是自定义文本。
  assert.equal(sections[0].text(), BASELINE_TEXT.contract)
  assert.equal(sections[1].text(), BASELINE_TEXT.requestDiscipline)
  assert.equal(sections.at(-1).text(), '')
  baseline = { ...baseline, contract: false }
  assert.equal(sections[0].text(), '')
  assert.equal(sections[2].text(), BASELINE_TEXT.toolOutputDiscipline)
})

test('自定义文本:勾选才注入,换行原样保留,纯空白视同空段', () => {
  let baseline = normalizeBaseline({ customText: 'line one\nline two' })
  const sections = baselineSections(() => baseline)
  const custom = sections.find((section) => section.name === 'session-context-config:custom-text')
  assert.notEqual(custom, undefined)
  assert.equal(custom.text(), '')
  baseline = { ...baseline, custom: true }
  assert.equal(custom.text(), 'line one\nline two')
  baseline = { ...baseline, customText: '  \n\t ' }
  assert.equal(custom.text(), '')
  baseline = { ...baseline, customText: 'again' }
  assert.equal(custom.text(), 'again')
})

test('段顺序排在部署段之后（附加规则收尾），且互不重复', () => {
  const orders = baselineSections(() => BASELINE_DEFAULTS).map((section) => section.order)
  assert.deepEqual(orders.slice().sort((a, b) => a - b), orders)
  // 宿主最大段位是 deployment:persona-suffix 的 10200,附加规则必须排在它之后。
  for (const order of orders) assert.ok(order > 10200)
  assert.equal(new Set(orders).size, orders.length)
})

test('complete 合并已移除：附加规则只作为全局段存在', () => {
  assert.equal(Object.hasOwn(BASELINE_DEFAULTS, 'inCompletePrompt'), false)
  // 不拿默认值当锚:旧字段读入后既不出现、也不影响任何现有开关。
  assert.equal(Object.hasOwn(normalizeBaseline({ inCompletePrompt: false }), 'inCompletePrompt'), false)
  assert.equal(normalizeBaseline({ inCompletePrompt: false }).contract, BASELINE_DEFAULTS.contract)
})

test('环境事实格式：仓库/非仓库/探测失败三态', () => {
  const base = { platform: 'win32', osType: 'Windows_NT', osRelease: '10.0.26200', shell: 'pwsh' }
  const repo = environmentFactsText({ ...base, git: { kind: 'repo', branch: 'main', dirty: false } })
  assert.match(repo, /platform: win32 \(Windows_NT 10\.0\.26200\)/)
  assert.match(repo, /shell: pwsh/)
  assert.match(repo, /repository on branch main, working tree clean/)
  assert.match(environmentFactsText({ ...base, git: { kind: 'repo', branch: 'main', dirty: true } }), /dirty/)
  assert.match(environmentFactsText({ ...base, git: { kind: 'none' } }), /not a git repository/)
  assert.match(environmentFactsText({ ...base, git: { kind: 'unknown', reason: 'git timed out' } }), /unknown \(git timed out\)/)
  assert.equal(environmentFactsText(null), '')
  assert.doesNotMatch(repo, /[A-Za-z]:\\/)
})

test('真实 git 探测：仓库带分支与脏标记，普通目录判为 none', () => {
  clearGitCache()
  const repo = tempDir('scc-repo-')
  const plain = tempDir('scc-plain-')
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(join(repo, 'a.txt'), 'a', 'utf8')
    const status = probeGit(repo, realGit)
    assert.equal(status.kind, 'repo')
    assert.equal(status.branch, 'main')
    // 全新仓库里 a.txt 是未跟踪文件；--untracked-files=no 不算脏，这里断言的是读取成功而非具体值
    assert.equal(typeof status.dirty, 'boolean')
    assert.equal(probeGit(plain, realGit).kind, 'none')
  } finally {
    rmSync(repo, { recursive: true, force: true })
    rmSync(plain, { recursive: true, force: true })
  }
})

test('git 缺失或超时降级为 unknown，不抛错', () => {
  clearGitCache()
  const dir = tempDir('scc-missing-')
  try {
    const missing = probeGit(dir, () => {
      const error = new Error('spawn git ENOENT')
      error.code = 'ENOENT'
      throw error
    })
    assert.deepEqual(missing, { kind: 'unknown', reason: 'git is not installed' })
    clearGitCache()
    const timeout = probeGit(dir, () => {
      const error = new Error('timeout')
      error.killed = true
      throw error
    })
    assert.deepEqual(timeout, { kind: 'unknown', reason: 'git timed out' })
    clearGitCache()
    const failed = probeGit(dir, () => {
      const error = new Error('boom')
      error.stderr = 'fatal: something else'
      error.status = 1
      throw error
    })
    assert.equal(failed.kind, 'unknown')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('探测缓存命中后不再调用 git（同一目录第二次不执行命令）', () => {
  clearGitCache()
  const dir = tempDir('scc-cache-')
  let calls = 0
  try {
    const run = () => {
      calls += 1
      return '## main\n'
    }
    probeGit(dir, run)
    probeGit(dir, run)
    assert.equal(calls, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('未跟踪文件不计入脏，已跟踪文件改动计入', () => {
  clearGitCache()
  const repo = tempDir('scc-dirty-')
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-m', 'init'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(join(repo, 'tracked.txt'), 'a', 'utf8')
    execFileSync('git', ['add', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-m', 'add'], { cwd: repo, stdio: 'ignore' })
    assert.equal(probeGit(repo, realGit).dirty, false)
    clearGitCache()
    writeFileSync(join(repo, 'tracked.txt'), 'b', 'utf8')
    assert.equal(probeGit(repo, realGit).dirty, true)
    clearGitCache()
    execFileSync('git', ['checkout', '--', 'tracked.txt'], { cwd: repo, stdio: 'ignore' })
    writeFileSync(join(repo, 'untracked.txt'), 'c', 'utf8')
    assert.equal(probeGit(repo, realGit).dirty, false)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})
