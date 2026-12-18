import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homeDirectory } from './state.ts'

// 只保存最后一轮的展示数据，不保留 Agent、消息、工具参数或完整档位配置。
// 按时间命名以便淘汰，文件名不接受来自 HTTP 的路径片段。
const LIMIT = 100
const filePattern = /^\d{13}-[a-f0-9]{64}\.json$/

export function createSessionHistory() {
  const dir = join(homeDirectory(), 'session-context-config-history')
  const suffix = (id: string) => '-' + createHash('sha256').update(id).digest('hex') + '.json'

  function files() {
    try {
      return readdirSync(dir).filter(name => filePattern.test(name)).sort().reverse()
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  function read(id: string) {
    const key = suffix(id)
    const file = files().find(name => name.endsWith(key))
    if (!file) return null
    const data = JSON.parse(readFileSync(join(dir, file), 'utf8'))
    if (data?.sessionId !== id || data.archived !== true || data.subagent !== true || !Array.isArray(data.tools)) {
      throw new Error('无效的子代理状态快照')
    }
    return data
  }

  function save(status: { sessionId: string; subagent: boolean; tools: unknown[]; profileName: string | null }) {
    if (!status.subagent) return
    const capturedAt = Date.now()
    const key = suffix(status.sessionId)
    const file = String(capturedAt) + key
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const temp = join(dir, randomUUID() + '.tmp')
    try {
      writeFileSync(temp, JSON.stringify({ ...status, archived: true, capturedAt }), { flag: 'wx', mode: 0o600 })
      renameSync(temp, join(dir, file))
    } finally {
      rmSync(temp, { force: true })
    }
    let retained = 0
    for (const name of files()) {
      const superseded = name !== file && name.endsWith(key)
      if (!superseded) retained += 1
      if (superseded || retained > LIMIT) rmSync(join(dir, name), { force: true })
    }
  }

  return { read, save }
}
