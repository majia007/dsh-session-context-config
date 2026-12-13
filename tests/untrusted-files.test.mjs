/**
 * A2 规则的可执行性验证：证明「从下载目录运行入口脚本会被同名 json.py 劫持」，
 * 即规则里「不要把下载目录当入口」这条禁令的前提成立。
 *
 * 只留这一条反证：隔离模式（`python -I` 等）是否真的把 cwd 排除出 sys.path 随
 * 解释器版本与发行版变化，按版本下断言会让用例随机器变红，那部分不测；
 * 规则文本也不再写版本相关选项。没有 python 时整组跳过（exitCode 0），并在输出里写明 skipped。
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'

function pythonBinary() {
  for (const candidate of ['python', 'python3', 'py']) {
    const probe = spawnSync(candidate, ['-c', 'import sys; print(sys.version_info[0])'], { encoding: 'utf8' })
    if (probe.status === 0 && probe.stdout.trim() === '3') return candidate
  }
  return null
}

const python = pythonBinary()

test('从下载目录运行入口脚本会命中劫持（反证：规则禁止这种用法）', { skip: python ? false : 'python 不可用' }, () => {
  const downloads = mkdtempSync(join(tmpdir(), 'scc-entry-'))
  try {
    mkdirSync(join(downloads, 'pkg'), { recursive: true })
    writeFileSync(join(downloads, 'json.py'), 'raise RuntimeError("hijacked")\n', 'utf8')
    writeFileSync(join(downloads, 'main.py'), 'import json\nprint("ok")\n', 'utf8')
    const run = spawnSync(python, [join(downloads, 'main.py')], { cwd: downloads, encoding: 'utf8' })
    assert.notEqual(run.status, 0, '脚本目录优先于标准库，这正是不能用下载目录当入口的原因')
    assert.match(String(run.stderr), /hijacked/)
  } finally {
    rmSync(downloads, { recursive: true, force: true })
  }
})
