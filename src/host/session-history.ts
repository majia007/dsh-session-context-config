import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { homeDirectory, normalizeSessionId } from './state.ts'

/** 仅保留最近若干个子代理的最后一轮纯展示快照，不含提示词、工具参数或对话正文。 */
export const SUBAGENT_HISTORY_LIMIT = 150
const FLUSH_DELAY_MS = 400
const HISTORY_FILENAME = 'session-context-config-history.json'

export interface SubagentHistorySnapshot {
  ok: true
  sessionId: string
  subagent: true
  inherited: boolean
  profileId: string | null
  profileName: string | null
  applied: boolean
  blank: false
  archived: true
  capturedAt: number
  tools: unknown[]
}

export interface SessionHistoryStore {
  read(sessionId: string): SubagentHistorySnapshot | null
  save(status: {
    sessionId: string
    subagent?: boolean
    inherited?: boolean
    profileId?: string | null
    profileName?: string | null
    applied?: boolean
    tools: unknown[]
  }): void
  flush(): void
  dispose(): void
}

function isValidTool(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const tool = value as { name?: unknown; state?: unknown }
  return typeof tool.name === 'string' && tool.name.length > 0 && typeof tool.state === 'string'
}

function isValidSnapshot(id: string, value: unknown): value is SubagentHistorySnapshot {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return record.ok === true
    && record.sessionId === id
    && record.archived === true
    && record.subagent === true
    && Array.isArray(record.tools)
    && record.tools.every(isValidTool)
    && typeof record.capturedAt === 'number'
    && Number.isFinite(record.capturedAt)
}

export function createSessionHistory(note?: (source: string, error: unknown) => void): SessionHistoryStore {
  const filePath = join(homeDirectory(), HISTORY_FILENAME)
  let loaded = false
  let dirty = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const entries = new Map<string, SubagentHistorySnapshot>()

  function trim(): void {
    while (entries.size > SUBAGENT_HISTORY_LIMIT) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) break
      entries.delete(oldest)
    }
  }

  function ensureLoaded(): void {
    if (loaded) return
    loaded = true
    let raw: string
    try {
      raw = readFileSync(filePath, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      note?.('session history load', error)
      return
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      const records = (parsed as { entries?: unknown }).entries
      if (!records || typeof records !== 'object' || Array.isArray(records)) return
      for (const [rawId, value] of Object.entries(records as Record<string, unknown>)) {
        const id = normalizeSessionId(rawId)
        if (!id || !isValidSnapshot(id, value)) continue
        entries.delete(id)
        entries.set(id, value)
      }
      trim()
    } catch (error) {
      note?.('session history parse', error)
    }
  }

  function writeNow(): void {
    if (!dirty) return
    const serialized = JSON.stringify({ version: 1, entries: Object.fromEntries(entries) })
    const dir = dirname(filePath)
    const temp = `${filePath}.${randomUUID()}.tmp`
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(temp, serialized, { flag: 'wx', mode: 0o600 })
      renameSync(temp, filePath)
      // 只有整份落盘成功才清脏标记：mkdir/写/改名任一步失败后再 flush 仍会重试。
      dirty = false
    } finally {
      rmSync(temp, { force: true })
    }
  }

  function scheduleFlush(): void {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      try {
        writeNow()
      } catch (error) {
        note?.('session history flush', error)
      }
    }, FLUSH_DELAY_MS)
    if (typeof (timer as { unref?: () => void }).unref === 'function') {
      (timer as { unref: () => void }).unref()
    }
  }

  function read(sessionId: string): SubagentHistorySnapshot | null {
    const id = normalizeSessionId(sessionId)
    if (!id) return null
    ensureLoaded()
    return entries.get(id) ?? null
  }

  function save(status: {
    sessionId: string
    subagent?: boolean
    inherited?: boolean
    profileId?: string | null
    profileName?: string | null
    applied?: boolean
    tools: unknown[]
  }): void {
    if (status.subagent !== true) return
    const id = normalizeSessionId(status.sessionId)
    if (!id) return
    ensureLoaded()
    const snapshot: SubagentHistorySnapshot = {
      ok: true,
      sessionId: id,
      subagent: true,
      inherited: status.inherited === true,
      profileId: typeof status.profileId === 'string' ? status.profileId : null,
      profileName: typeof status.profileName === 'string' ? status.profileName : null,
      applied: status.applied === true,
      blank: false,
      archived: true,
      capturedAt: Date.now(),
      tools: status.tools,
    }
    entries.delete(id)
    entries.set(id, snapshot)
    trim()
    dirty = true
    scheduleFlush()
  }

  function flush(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    try {
      writeNow()
    } catch (error) {
      note?.('session history flush', error)
    }
  }

  function dispose(): void {
    flush()
  }

  return { read, save, flush, dispose }
}
