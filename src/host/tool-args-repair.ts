/**
 * 工具调用参数「闭合双引号错位」修复（纯逻辑，不碰宿主服务）。
 *
 * 模型偶发把字符串的闭合双引号提前落在末尾内容字符之前，例如
 * `{"job_id": "pwsh-44a0aeb9c54447e"1}` 本应是 `{"job_id": "pwsh-44a0aeb9c54447e1"}`。
 * 宿主目前把这种不是合法 JSON 对象的参数按 INVALID_TOOL_ARGUMENTS 重试/报错；
 * 这里只在流上把这种明显错位的引号挪回字符串末尾，修成合法 JSON 对象才生效，
 * 否则原样放行，不猜其它类型的 JSON 错误（未转义内引号不按转义处理）。
 *
 * 流适配器有两条路径：
 * - DeepSeek Messages：`block-end` 带原始参数字符串，校验在随后 message_stop 抛错；
 * - pi-ai：参数出错的调用不产出 `block-end`，只在 `tool-call-delta` 里累积原始参数，
 *   并在 `finish` 错误块里报 INVALID_TOOL_ARGUMENTS。
 * 两者都在 `llm/stream` waterfall 可见的 chunk 序列里，所以由同一份流变换处理。
 */

/** 流 chunk 的最小结构面（宿主 StreamChunk 的宽松镜像，避免依赖宿主包类型）。 */
export interface ToolArgumentChunk {
  type: string
  [key: string]: unknown
}

interface OpenToolCall {
  id: string
  name: string
  args: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null
}

function parsesAsToolObject(raw: string): boolean {
  try {
    return asRecord(JSON.parse(raw)) !== null
  } catch {
    return false
  }
}

function indexOf(chunk: ToolArgumentChunk): number | null {
  const index = chunk.index
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index : null
}

/** 错位引号之后紧跟的必须是内容字符：空白、转义、引号与结构符都不算。 */
function isContentStart(next: string | undefined): boolean {
  if (next === undefined) return false
  if (/\s/.test(next)) return false
  if (next === '"' || next === '\\' || next === ',' || next === '}' || next === ']'
    || next === ':' || next === '{' || next === '[') return false
  const code = next.codePointAt(0)
  return code !== undefined && code > 0x1f
}

/** 错位引号被丢掉、字符串还没闭合时，遇到结构分隔符就应在它前面补上闭合引号。 */
function isAutoCloseDelimiter(char: string, key: boolean): boolean {
  if (key) return char === ':' || char === ',' || char === '}' || char === ']'
  return char === ',' || char === '}' || char === ']'
}

/**
 * 试试修复「闭合双引号提前落在末尾内容字符之前」的 JSON 文本。
 * @param raw - 模型给出的原始工具参数文本。
 * @returns 修复后仍是合法 JSON 对象的文本；无需修复、未发现该错位或修不成合法对象时返回 null。
 */
export function repairMisplacedClosingQuote(raw: string): string | null {
  if (typeof raw !== 'string' || raw.length === 0) return null
  if (parsesAsToolObject(raw)) return null

  let out = ''
  const containers: Array<'object' | 'array'> = []
  let previousSignificant = ''
  let inString = false
  let stringIsKey = false
  let misplaced = false
  let changed = false
  let index = 0

  while (index < raw.length) {
    const ch = raw[index]

    if (!inString) {
      if (/\s/.test(ch)) {
        out += ch
        index += 1
        continue
      }
      if (ch === '"') {
        stringIsKey = containers.at(-1) === 'object'
          && (previousSignificant === '{' || previousSignificant === ',')
        out += ch
        inString = true
        misplaced = false
        index += 1
        continue
      }
      if (ch === '{') {
        out += ch
        containers.push('object')
        previousSignificant = ch
        index += 1
        continue
      }
      if (ch === '[') {
        out += ch
        containers.push('array')
        previousSignificant = ch
        index += 1
        continue
      }
      if (ch === '}' || ch === ']') {
        out += ch
        containers.pop()
        previousSignificant = ch
        index += 1
        continue
      }
      if (ch === ':' || ch === ',') {
        out += ch
        previousSignificant = ch
        index += 1
        continue
      }
      out += ch
      previousSignificant = ch
      index += 1
      continue
    }

    if (ch === '\\') {
      out += ch
      const escaped = raw[index + 1]
      if (escaped !== undefined) {
        out += escaped
        index += 2
        continue
      }
      index += 1
      continue
    }

    if (ch === '"') {
      const next = raw[index + 1]
      const closesNormally = next === undefined
        || /\s/.test(next)
        || (stringIsKey ? next === ':' : next === ',' || next === '}' || next === ']')
      if (closesNormally || !isContentStart(next)) {
        out += ch
        inString = false
        misplaced = false
        previousSignificant = '"'
        index += 1
        continue
      }
      // 闭合引号提前落在内容字符之前：丢掉它，让后面的字符继续留在这个字符串里。
      misplaced = true
      changed = true
      index += 1
      continue
    }

    if (misplaced && /\s/.test(ch)) {
      // 错位引号后面已经补了内容、紧跟着空白再加分隔符(格式化换行/缩进)时，
      // 空白属于 JSON 排版而不是字符串内容：在这里先闭合，空白交给外层原样复制。
      let look = index + 1
      while (look < raw.length && /\s/.test(raw[look])) look += 1
      const next = raw[look]
      if (next !== undefined && isAutoCloseDelimiter(next, stringIsKey)) {
        out += '"'
        inString = false
        misplaced = false
        changed = true
        previousSignificant = '"'
        continue
      }
    }

    if (misplaced && isAutoCloseDelimiter(ch, stringIsKey)) {
      out += '"'
      inString = false
      misplaced = false
      changed = true
      previousSignificant = '"'
      continue
    }

    out += ch
    index += 1
  }

  if (inString && misplaced) {
    out += '"'
    changed = true
  }
  if (!changed || !parsesAsToolObject(out)) return null
  return out
}

/**
 * 包一层模型流：在宿主校验工具参数之前，修掉闭合双引号错位的工具调用块，
 * 并把对应的 INVALID_TOOL_ARGUMENTS 错误 finish 换回正常的工具调用结束。
 * @param source - 下游（适配器或内层 middleware）产出的 chunk 流。
 * @param onError - 本模块处理某个 chunk 抛错时的诊断回调；该 chunk 原样放行，不打断请求。
 * @returns 修复后的 chunk 流。
 */
export async function* repairToolArgumentStream(
  source: AsyncIterable<ToolArgumentChunk>,
  onError?: (error: unknown) => void,
): AsyncGenerator<ToolArgumentChunk> {
  const open = new Map<number, OpenToolCall>()
  const closed = new Set<number>()
  let repairedCount = 0
  let unrepairedCount = 0

  const processChunk = (chunk: ToolArgumentChunk): ToolArgumentChunk[] => {
    if (chunk.type === 'block-start') {
      const index = indexOf(chunk)
      if (index !== null && chunk.blockType === 'tool-call') {
        closed.delete(index)
        if (!open.has(index)) open.set(index, { id: '', name: '', args: '' })
      }
      return [chunk]
    }

    if (chunk.type === 'tool-call-delta') {
      const index = indexOf(chunk)
      if (index === null || closed.has(index)) return [chunk]
      const entry = open.get(index) ?? { id: '', name: '', args: '' }
      if (typeof chunk.id === 'string' && chunk.id.length > 0) entry.id = chunk.id
      if (typeof chunk.name === 'string' && chunk.name.length > 0) entry.name = chunk.name
      if (typeof chunk.argumentsDelta === 'string') entry.args += chunk.argumentsDelta
      open.set(index, entry)
      return [chunk]
    }

    if (chunk.type === 'block-end') {
      const block = asRecord(chunk.block)
      if (block?.type !== 'tool-call') return [chunk]
      const index = indexOf(chunk)
      if (index !== null) {
        open.delete(index)
        closed.add(index)
      }
      const raw = block.arguments
      if (typeof raw === 'string' && parsesAsToolObject(raw)) return [chunk]
      if (typeof raw === 'string') {
        const repaired = repairMisplacedClosingQuote(raw)
        if (repaired !== null) {
          repairedCount += 1
          return [{ ...chunk, block: { ...block, arguments: repaired } }]
        }
      }
      unrepairedCount += 1
      return [chunk]
    }

    if (chunk.type === 'finish') {
      const reason = asRecord(chunk.reason)
      const failure = asRecord(reason?.failure)
      if (reason?.kind !== 'error' || failure?.code !== 'INVALID_TOOL_ARGUMENTS') return [chunk]

      const endings: ToolArgumentChunk[] = []
      if (open.size > 0) {
        // pi-ai：出错跳过了 block-end，用 tool-call-delta 累积的原始参数重建闭合块。
        const pending = [...open.entries()].sort(([a], [b]) => a - b)
        const repaired: Array<{ index: number; id: string; name: string; args: string }> = []
        for (const [index, entry] of pending) {
          if (entry.id.length === 0 || entry.name.length === 0) return [chunk]
          const fixed = repairMisplacedClosingQuote(entry.args)
          if (fixed === null) return [chunk]
          repaired.push({ index, id: entry.id, name: entry.name, args: fixed })
        }
        if (unrepairedCount > 0) return [chunk]
        for (const item of repaired) {
          endings.push({
            type: 'block-end',
            index: item.index,
            block: { type: 'tool-call', id: item.id, name: item.name, arguments: item.args },
          })
        }
        repairedCount += repaired.length
        open.clear()
      }

      if (repairedCount === 0 || unrepairedCount > 0) return [chunk]
      return [...endings, { type: 'finish', reason: { kind: 'tool-calls' } }]
    }

    return [chunk]
  }

  for await (const chunk of source) {
    let outputs: ToolArgumentChunk[]
    try {
      outputs = processChunk(chunk)
    } catch (error) {
      onError?.(error)
      outputs = [chunk]
    }
    for (const output of outputs) yield output
  }
}
