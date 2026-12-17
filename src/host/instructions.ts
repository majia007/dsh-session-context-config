/**
 * 已读工作区指令去重：模型用 `read` 读过某个 AGENTS.md 之后，宿主的
 * `agent-instructions` 仍会在下一次文件触碰时把同一份正文再注入一遍
 * （`Additional instructions from: ...`）。这里记录「本会话整份读取过的文件 +
 * read 让模型看到的正文指纹」，在 pre-step 过滤器里剔除内容仍一致的 Additional section。
 *
 * 为什么按「read 可见内容」而不是文件全文摘要：
 * - `read` 会把超过单行上限的行截断并加
 *   `... (line truncated to N chars)` 标记；文件超过字节/行数上限时还会在中间停下
 *   （返回 `Output capped` / `Showing lines 1-x of y`）。这两种情况下模型拿到的仍是
 *   「从第 1 行开始、能覆盖的整份前段」，只是被工具截短了；仓库里的 AGENTS.md 普遍
 *   超过 read 的字节上限或带超长行，若把它们判成「没读完」，整份正文会在下一步被原样重注一遍
 *   （实测 31KB 的 AGENTS.md 正是如此）。所以：
 *   - 行内截断不算没读完：从标记解析 read 的单行上限，比对注入正文时按同一上限重渲染
 *     长行再比摘要；
 *   - 字节/行数上限截断时只比已读前 `coveredLines` 行的前缀（模型仍知道未读部分及其
 *     续读方式，因为 read 结果里带着续读提示）。
 * - 仍带内容指纹而不是只看路径：read 之后文件可能被 edit，可见部分一旦变化就保留注入。
 *   局限：被 read 截掉的行尾或未读尾部只改内容不改行数时，指纹看不出来（那部分模型
 *   本来也没看到）。
 * - 剪枝前还要核对读取证据仍在本会话可见面里（`surface.nodes` + `eventAt`，与
 *   workspace-mods 同一口径）：压缩/替换把 read 结果移出可见面后，宿主的
 *   `agent-instructions` 会重新发 Additional，此时旧记录不能再用来剪，否则模型永远
 *   拿不到该文件。读不到可见面（老宿主、假会话）时退回纯进程内记录。
 *
 * 边界：只处理根会话与有有效显式指派的子代理自己发起的、从第 1 行开始且没有显式只看
 * 一段的 read（offset 缺省/1，limit 缺省或覆盖到文件末尾）；未指派子代理的 read 不记，
 * PTC 程序里的嵌套 read 也不记（结果不在模型可见历史里）。只删 Additional，文件改动后
 * 的 Updated 与删除通知保留；记录不落盘，跨进程恢复后需要重新读过才生效。
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import type { AgentLike } from '../types.ts'

const SYSTEM_REMINDER_OPEN = '<system-reminder>'
const SYSTEM_REMINDER_CLOSE = '</system-reminder>'

/**
 * 动态注入消息里每个 section 的标题行。`Instructions from:` 是基线、`Additional`
 * 是文件触碰后的新发现、`Updated` 是内容变化、`Instructions removed` 是删除通知；
 * 只有 `Additional` 是「同一份内容再注入一次」的场景。
 */
const SECTION_HEAD = /^(Additional instructions from|Updated instructions from|Instructions from|Instructions removed): (.+)$/
const SECTION_HEAD_PREFIXES = [
  'Additional instructions from: ',
  'Updated instructions from: ',
  'Instructions from: ',
  'Instructions removed: ',
] as const
const READ_TOOL_NAME = 'read'
/** 单个会话的路径上限：read 可能高频，长会话不能无限涨。 */
const READ_PATHS_LIMIT = 500
/**
 * read 的单行截断标记（`tool-fs` 的 `read-render.ts` 同形）：正文超上限时输出前 N 字符
 * 加这个后缀。标记前的正文长度必须恰好等于 N，才认作 read 自己截出来的行——避免把
 * 正文里碰巧以同样字样结尾的普通行误判成截断。
 */
const TRUNCATED_LINE = /^([\s\S]*)\.\.\. \(line truncated to (\d+) chars\)$/

interface SessionKitLike {
  sessionOf(agent: AgentLike | undefined | null): { header?: Record<string, unknown> | null } | null
  sessionIdOf(agent: AgentLike | undefined | null): string | null
  isRootAgent(agent: AgentLike | undefined | null): boolean
}

/** 一次「整份读取」的可见窗口：指纹、覆盖行数与单行截断上限。 */
export interface InstructionReadRecord {
  /** read 让模型看到的正文指纹（逐行剥离尾部 \r 后整体 trim；长行保留 read 截断后的形态）。 */
  digest: string
  /** read 覆盖到的行数（从第 1 行起）；被字节/行数上限截断时小于 totalLines。 */
  coveredLines: number
  /** 读取时文件的总行数（read 结构化输出的 totalLines）。 */
  totalLines: number
  /** 是否读到了最后一行；行内截断不影响完整性，字节/行数截断才算不完整。 */
  complete: boolean
  /** read 的单行截断上限；这次读取没有长行被截断时缺省。 */
  lineCap?: number
}

/** 已读工作区指令的会话级记录：路径键 → 整份读取的可见窗口。 */
export interface InstructionReadTracker {
  /** 从一次 `tools/result` 里收集整份读取；非 read / 失败 / 显式只读一段一律忽略。 */
  observe(exec: unknown, result: unknown): void
  /** 该会话在某个路径键上记录到的整份读取。 */
  recordFor(sessionId: string, key: string): InstructionReadRecord | undefined
  /** 会话结束或 agent 释放时清掉记录。 */
  release(sessionId: string): void
}

/** 归一化绝对路径作为比较键；Windows 大小写不敏感。 */
export function pathKey(path: string): string {
  const resolved = resolve(path)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

/**
 * 从 cwd 向上找项目根（`.git` 标记），与宿主 agent-instructions 的默认
 * `projectRootMarkers` 一致；找不到时回落到 cwd（宿主同样以 cwd 为根）。
 */
export function findProjectRoot(cwd: string): string {
  const root = resolve(cwd)
  let current = root
  for (;;) {
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) return root
    current = parent
  }
}

/** read 逐行剥离行尾 `\r`（与 `read-render.ts` 的 `stripCarriageReturn` 同形）。 */
function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

/** 按 read 的单行上限折叠一行（与 `read-render.ts` 的 `truncateLine` 同形）。 */
function truncateReadLine(line: string, cap: number): string {
  return line.length > cap ? `${line.substring(0, cap)}... (line truncated to ${cap} chars)` : line
}

/** 解析行尾的 read 截断标记并返回单行上限；不是 read 自己截出来的行返回 undefined。 */
function truncatedLineCap(text: string): number | undefined {
  const match = TRUNCATED_LINE.exec(text)
  if (!match) return undefined
  const cap = Number(match[2])
  if (!Number.isSafeInteger(cap) || cap < 0) return undefined
  return match[1].length === cap ? cap : undefined
}

/** read 可见行列表的指纹：去掉整体首尾空白后取 sha1。 */
function digestReadLines(lines: string[]): string {
  return createHash('sha1').update(lines.join('\n').trim()).digest('hex')
}

/** read 参数里显式给出的行数上限；缺省/非法都按未限定处理（宿主会先校验参数）。 */
function requestedReadLimit(execution: { arguments?: unknown }): number | undefined {
  const args = execution.arguments
  if (typeof args !== 'object' || args === null) return undefined
  const limit = (args as { limit?: unknown }).limit
  return typeof limit === 'number' && Number.isFinite(limit) ? limit : undefined
}

/**
 * 从一次成功的 `read` 结构化输出还原「整份读取」记录。
 *
 * 完整 = offset 为 1、行数等于 totalLines；被字节/行数上限截断时允许只覆盖前
 * `coveredLines` 行，但前提是这次调用没有显式限制到部分行（limit 缺省或 >= totalLines）
 * ——显式 `limit`/`offset` 只读一段不算整份读取。行内截断（长行带标记）不视为不完整，
 * 记下上限供比对时按同一口径重渲染。
 */
function wholeFileRead(
  execution: { arguments?: unknown },
  value: unknown,
): { path: string; record: InstructionReadRecord } | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const output = value as { path?: unknown; offset?: unknown; lines?: unknown; totalLines?: unknown }
  if (typeof output.path !== 'string' || !isAbsolute(output.path)) return undefined
  if (output.offset !== 1) return undefined
  const totalLines = output.totalLines
  if (typeof totalLines !== 'number' || !Number.isInteger(totalLines) || totalLines < 0) return undefined
  if (!Array.isArray(output.lines) || output.lines.length > totalLines) return undefined
  const lines: string[] = []
  const truncated: boolean[] = []
  let lineCap: number | undefined
  for (const [index, raw] of output.lines.entries()) {
    const item = raw as { number?: unknown; text?: unknown } | null
    if (typeof item?.text !== 'string' || item.number !== index + 1) return undefined
    const cap = truncatedLineCap(item.text)
    truncated.push(cap !== undefined)
    if (cap !== undefined) {
      if (lineCap !== undefined && lineCap !== cap) return undefined
      lineCap = cap
    }
    lines.push(item.text)
  }
  // 同一次 read 的单行上限固定：没带标记却超过上限的行说明输出形状不符，不据此去重。
  if (lineCap !== undefined) {
    const cap = lineCap
    if (lines.some((text, index) => !truncated[index] && text.length > cap)) return undefined
  }
  const complete = lines.length === totalLines
  if (!complete) {
    if (lines.length === 0) return undefined
    const limit = requestedReadLimit(execution)
    if (limit !== undefined && limit < totalLines) return undefined
  }
  return {
    path: output.path,
    record: {
      digest: digestReadLines(lines),
      coveredLines: lines.length,
      totalLines,
      complete,
      ...lineCap === undefined ? {} : { lineCap },
    },
  }
}

/** 可见读取证据的匹配键：路径 + 记录的每一项，任一不同都不算同一次读取。 */
function readRecordSignature(path: string, record: InstructionReadRecord): string {
  return [
    pathKey(path),
    record.digest,
    record.coveredLines,
    record.totalLines,
    record.complete ? '1' : '0',
    record.lineCap ?? '',
  ].join('\u0000')
}

/**
 * 当前可见面里仍存在的 read 结构化结果（路径 + 记录特征）。
 *
 * 已读去重不能只看进程内记录：压缩/替换会把 read 结果移出 `surface.nodes`，宿主的
 * `agent-instructions` 也会重新发 Additional；此时若还按旧记录剪枝，模型就永远拿不到
 * 指令。读不到会话面（老宿主、假会话）时返回 undefined，调用方退回纯进程内记录。
 */
function visibleReadKeys(agent: AgentLike): Set<string> | undefined {
  const session = agent.session as {
    surface?: { nodes?: readonly number[] } | null
    eventAt?: (seq: number) => unknown
  } | null | undefined
  const nodes = session?.surface?.nodes
  const read = session?.eventAt
  if (!Array.isArray(nodes) || typeof read !== 'function') return undefined
  const keys = new Set<string>()
  try {
    for (const seq of nodes) {
      const event = read.call(session, seq) as { type?: unknown; data?: unknown } | null | undefined
      if (event?.type !== 'tool/result') continue
      const data = event.data as {
        message?: { isError?: unknown } | null
        meta?: unknown
      } | undefined
      if (data?.message?.isError === true) continue
      const observed = wholeFileRead({}, data?.meta)
      if (observed !== undefined) keys.add(readRecordSignature(observed.path, observed.record))
    }
  } catch {
    return undefined
  }
  return keys
}

/**
 * 记账范围由 `canTrack` 决定:缺省只记根会话;生产装配传入「根会话或有效显式指派子代理」
 * 的判定(见 index.ts),让被指派子代理自己的 read 也能剪掉同会话的重复注入。
 */
export function createReadInstructionTracker(
  kit: SessionKitLike,
  note: (source: string, error: unknown) => void,
  canTrack: (agent: AgentLike) => boolean = (agent) => kit.isRootAgent(agent),
): InstructionReadTracker {
  const sessions = new Map<string, Map<string, InstructionReadRecord>>()
  return {
    observe(exec, result) {
      try {
        const execution = exec as { name?: unknown; agent?: AgentLike; arguments?: unknown; parent?: unknown } | null
        // 只认模型直接发起的 read：PTC 程序里的嵌套 read 结果模型看不到，不能据此跳过注入。
        if (execution?.name !== READ_TOOL_NAME || execution.parent !== undefined) return
        const agent = execution.agent
        if (!agent || !canTrack(agent)) return
        const outcome = result as { isError?: unknown; value?: unknown } | null
        if (!outcome || outcome.isError === true) return
        const observed = wholeFileRead(execution, outcome.value)
        if (observed === undefined) return
        const sessionId = kit.sessionIdOf(agent)
        if (!sessionId) return
        let tracked = sessions.get(sessionId)
        if (!tracked) {
          tracked = new Map()
          sessions.set(sessionId, tracked)
        }
        const key = pathKey(observed.path)
        // 重新读过同一路径时刷新记录，并把它移到最新端（超限淘汰最旧）。
        tracked.delete(key)
        tracked.set(key, observed.record)
        while (tracked.size > READ_PATHS_LIMIT) {
          const oldest = tracked.keys().next().value
          if (oldest === undefined) break
          tracked.delete(oldest)
        }
      } catch (error) {
        note('read instruction tracker', error)
      }
    },
    recordFor(sessionId, key) {
      return sessions.get(sessionId)?.get(key)
    },
    release(sessionId) {
      sessions.delete(sessionId)
    },
  }
}

interface Segment {
  preamble: boolean
  kind?: string
  path?: string
  lines: string[]
}

/** 按 section 标题切分 `<system-reminder>` 的正文；标题前后都为空行才认作边界。 */
function splitSections(body: string): Segment[] {
  const lines = body.split('\n')
  const segments: Segment[] = []
  let current: Segment = { preamble: true, lines: [] }
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    const match = SECTION_HEAD.exec(line)
    const previousBlank = index === 0 || (lines[index - 1] ?? '').trim() === ''
    const nextBlank = index + 1 < lines.length && (lines[index + 1] ?? '').trim() === ''
    if (match && match[1] && match[2]?.trim() && previousBlank && nextBlank) {
      segments.push(current)
      current = { preamble: false, kind: match[1], path: match[2].trim(), lines: [line] }
      continue
    }
    current.lines.push(line)
  }
  segments.push(current)
  return segments
}

/**
 * Additional section 的正文：标题、适用说明行之后的部分。
 *
 * 宿主 `additionalSectionText` 固定是 `标题 \n\n 适用说明 \n\n 正文`；多个 section 用
 * `\n\n` 连接，非末段末尾因此会多出连接用的一个换行——按位置扣掉才能还原文件正文，
 * 供行数核对与按行截断重渲染。
 */
function sectionContent(segment: Segment, last: boolean): string {
  const lines = segment.lines.slice(1)
  let index = 0
  while (index < lines.length && lines[index] === '') index += 1
  // 标题后紧跟的适用说明（"These instructions apply to work under ..."）固定占一行。
  if (index < lines.length) index += 1
  // 适用说明后固定一个空行；再往后的空行属于文件正文（前导空行要保留）。
  if (index < lines.length && lines[index] === '') index += 1
  // 宿主用 `escapeInstructionFrameBody` 把正文里的 `</system-reminder>` 转义成
  // `<\/system-reminder>` 防止提前闭合框架；还原后再与 read 返回的原文比对。
  const content = lines.slice(index).join('\n').replaceAll('<\\/system-reminder>', SYSTEM_REMINDER_CLOSE)
  return last ? content : content.replace(/\n$/, '')
}

function startsWithSectionHead(text: string): boolean {
  return SECTION_HEAD_PREFIXES.some((prefix) => text.startsWith(prefix))
}

/** 把注入正文按 read 的可见口径重渲染成行列表：逐行剥尾部 \r，有单行上限时截断超长行。 */
function injectedReadLines(body: string, lineCap: number | undefined): string[] {
  const lines = body.split('\n').map(stripTrailingCr)
  // read 的 totalLines 不把文件末尾的换行当成额外一行：末尾换行产生的空元素去掉一个。
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lineCap === undefined ? lines : lines.map((line) => truncateReadLine(line, lineCap))
}

/**
 * 判断一段 Additional 正文是否就是记录里读过的内容（或被上限截断时的已读前段）。
 * 完整读取比整段指纹；字节/行数截断只比覆盖的前 `coveredLines` 行——未读尾部不在这次
 * read 里，无法用指纹核对，宁可按同一份内容处理（read 输出已带续读提示）。
 */
function matchesReadRecord(body: string, record: InstructionReadRecord): boolean {
  const lines = injectedReadLines(body, record.lineCap)
  if (record.complete) return digestReadLines(lines) === record.digest
  // 未读尾部若增删行，总行数对不上就保留注入（只改未读行内容无法从这次 read 看出）。
  if (lines.length !== record.totalLines) return false
  return digestReadLines(lines.slice(0, record.coveredLines)) === record.digest
}

/**
 * 剔除一条 `agent-instructions` 消息里与已读内容相同的 Additional section。
 *
 * @param text - 完整的 `<system-reminder>` 消息正文。
 * @param resolveRecord - 把 section 的 displayPath 解析成本会话记录的整份读取；不认识返回 undefined。
 * @returns 原文本（没有可删的）、重建后的文本，或 null（整条消息只剩空壳）。
 */
export function pruneReadInstructions(
  text: string,
  resolveRecord: (displayPath: string) => InstructionReadRecord | undefined,
): string | null {
  const open = `${SYSTEM_REMINDER_OPEN}\n`
  const close = `\n${SYSTEM_REMINDER_CLOSE}`
  if (!text.startsWith(open) || !text.endsWith(close)) return text
  const body = text.slice(open.length, text.length - close.length)
  const segments = splitSections(body)
  const last = segments.length - 1
  const kept: Segment[] = []
  let removed = 0
  for (const [index, segment] of segments.entries()) {
    if (!segment.preamble && segment.kind === 'Additional instructions from' && segment.path) {
      const record = resolveRecord(segment.path)
      if (record !== undefined && matchesReadRecord(sectionContent(segment, index === last), record)) {
        removed += 1
        continue
      }
    }
    kept.push(segment)
  }
  if (removed === 0) return text
  const blocks = kept
    .map((segment) => segment.lines.join('\n').replace(/\n+$/, ''))
    .filter((block) => block.trim().length > 0)
  if (!blocks.some((block) => startsWithSectionHead(block))) return null
  return `${SYSTEM_REMINDER_OPEN}\n${blocks.join('\n\n')}\n${SYSTEM_REMINDER_CLOSE}`
}

/** 把注入消息里相对项目根的 displayPath 解析成本会话记录的整份读取。 */
function resolveDisplayRecord(
  displayPath: string,
  sessionId: string,
  cwd: string,
  tracker: InstructionReadTracker,
  visibleKeys: () => Set<string> | undefined,
): InstructionReadRecord | undefined {
  // 用户全局指令的 displayPath 是 ~ / $DSH_HOME 预算前缀，不属于项目路径。
  if (displayPath.startsWith('~') || displayPath.startsWith('$')) return undefined
  const projectRoot = findProjectRoot(cwd)
  const bases = projectRoot === resolve(cwd) ? [projectRoot] : [projectRoot, cwd]
  for (const base of bases) {
    const key = pathKey(resolve(base, displayPath))
    const record = tracker.recordFor(sessionId, key)
    if (record === undefined) continue
    const visible = visibleKeys()
    if (visible !== undefined && !visible.has(readRecordSignature(key, record))) continue
    return record
  }
  return undefined
}

/**
 * 过滤一组 pre-step 消息：只处理 `agent-instructions` 来源，且只删与已读内容
 * 相同的 Additional section。
 */
export function pruneInstructionMessages<T extends { source?: { kind?: unknown } | null; content?: unknown }>(
  messages: T[],
  agent: AgentLike,
  tracker: InstructionReadTracker,
  kit: SessionKitLike,
): T[] {
  const sessionId = kit.sessionIdOf(agent)
  if (!sessionId) return messages
  const header = kit.sessionOf(agent)?.header
  const cwd = typeof header?.cwd === 'string' && isAbsolute(header.cwd) ? header.cwd : null
  if (!cwd) return messages
  // 只有真的解析到记录时才扫可见面；拿不到会话面时保持旧的纯进程内记录口径。
  let visible: Set<string> | undefined | null = null
  const visibleKeys = (): Set<string> | undefined => {
    if (visible === null) visible = visibleReadKeys(agent)
    return visible
  }
  let changed = false
  const next = messages.flatMap((message) => {
    if (message?.source?.kind !== 'agent-instructions') return [message]
    const content = message.content
    if (!Array.isArray(content)) return [message]
    let messageChanged = false
    const keptBlocks = content.flatMap((block) => {
      const item = block as { type?: unknown; text?: unknown } | null
      if (item?.type !== 'text' || typeof item.text !== 'string') return [block]
      const pruned = pruneReadInstructions(item.text, (displayPath) => resolveDisplayRecord(displayPath, sessionId, cwd, tracker, visibleKeys))
      if (pruned === item.text) return [block]
      messageChanged = true
      return pruned === null ? [] : [{ ...item, text: pruned }]
    })
    if (!messageChanged) return [message]
    changed = true
    return keptBlocks.length === 0 ? [] : [{ ...message, content: keptBlocks }]
  })
  return changed ? next : messages
}
