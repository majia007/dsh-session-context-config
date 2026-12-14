/**
 * 工具说明的按需翻译(只给配置面板显示用,不碰模型侧的工具 schema)。
 *
 * 缓存按**原始文本**做 key:同一段描述只翻一次;插件/工具升级后描述文本变了自然
 * 落到新 key,旧译文不会被误用。缓存落在 $DSH_HOME 下的独立文件,与档位状态解耦。
 *
 * 模型走宿主已配置的默认模型:agentDefaultModel.currentSelection() → llm.prepareCall,
 * 与 dsh-web-extract 同一条链路;没有默认模型时报错,面板保持英文并显示原因。
 *
 * 不设超时、不传 `maxTokens`:工具描述可以很长,译文预算与耗时交给模型自身默认。
 * 终止原因必须判读(见 `finishFailure`),半截译文不能当成成功写进缓存。
 */
import { join } from 'node:path'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homeDirectory } from './state.ts'
import type { HostContext } from '../types.ts'

// 2:旧版把 `finish` 忽略掉了,缓存里可能存着被 800-token 截断或中止时的半截译文;
// 升版本让整份旧缓存失效(只影响下次打开面板时重翻一遍,不丢用户配置)。
const CACHE_VERSION = 2
const MAX_ENTRIES = 500
const MAX_SOURCE_CHARS = 8000

const SYSTEM_PROMPT = [
  '你是翻译器。把用户给出的工具描述翻译成简体中文。',
  '保留工具名、参数名、代码标识符、URL、产品名与专有名词，不要添加解释，不要改写语义。',
  '只输出译文。',
].join('\n')

interface StoredEntry {
  src: string
  zh: string
  at: number
}

interface CacheFile {
  version: number
  entries: StoredEntry[]
}

/** 双端最小面:LLM 一次性调用。 */
interface LlmPreparedCall {
  config: Record<string, unknown>
  stream(options: Record<string, unknown>): AsyncIterable<unknown>
}

interface LlmService {
  prepareCall?: (options: Record<string, unknown>, signal?: AbortSignal) => Promise<LlmPreparedCall>
}

interface DefaultModelService {
  currentSelection?: () => unknown
}

/** 宿主 stream 终止 chunk(`finish`)的最小形状:报错/中止的原因只放在这里。 */
interface FinishReasonLike {
  kind?: unknown
  failure?: { message?: unknown; code?: unknown }
}

/**
 * 把终止原因翻成给人看的错误文案;正常结束(`stop`)返回 null。
 *
 * **必须判读**:宿主把「供应商报错」和「被中止」都只放进 `finish` chunk 而不抛异常
 * (`llm` 服务的 `adapterStream`),只看 `text-delta` 会把半截译文当成成功、还会写进
 * 永久缓存;`max-tokens` 同样意味着译文不完整。
 * @param reason - 最后一条 `finish` 的 `reason`;缺失按正常结束处理。
 */
function finishFailure(reason: FinishReasonLike | null): string | null {
  const kind = typeof reason?.kind === 'string' ? reason.kind : 'stop'
  if (kind === 'stop') return null
  const detail = typeof reason?.failure?.message === 'string' && reason.failure.message !== '' ? reason.failure.message : ''
  const code = typeof reason?.failure?.code === 'string' && reason.failure.code !== '' ? `（${reason.failure.code}）` : ''
  if (kind === 'error') return `翻译模型调用失败：${detail || '未知错误'}${code}`
  if (kind === 'aborted') return '翻译模型调用被中止'
  if (kind === 'max-tokens') return '译文超出模型输出上限，未取到完整结果'
  return `翻译模型未正常结束（${kind}）`
}

export interface TranslationRuntime {
  lookup(text: string): string | null
  /** 翻译一段文本;命中缓存直接返回。 */
  translate(text: string, signal?: AbortSignal): Promise<string>
  dispose(): void
}

export function translationsPath(): string {
  return join(homeDirectory(), 'session-context-config-translations.json')
}

export function createTranslationRuntime(ctx: HostContext, note: (source: string, error: unknown) => void): TranslationRuntime {
  const cache = new Map<string, string>()
  const inflight = new Map<string, Promise<string>>()
  let loaded = false
  let dirty = false

  function load(): void {
    if (loaded) return
    loaded = true
    try {
      const parsed = JSON.parse(readFileSync(translationsPath(), 'utf8')) as Partial<CacheFile>
      if (parsed?.version !== CACHE_VERSION || !Array.isArray(parsed.entries)) return
      for (const entry of parsed.entries) {
        if (!entry || typeof entry.src !== 'string' || typeof entry.zh !== 'string' || !entry.src || !entry.zh) continue
        cache.set(entry.src, entry.zh)
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code
      if (code !== 'ENOENT') note('translations', error)
    }
  }

  function persist(): void {
    if (!dirty) return
    dirty = false
    try {
      const entries: StoredEntry[] = [...cache.entries()].slice(-MAX_ENTRIES).map(([src, zh], index) => ({ src, zh, at: index }))
      const body = JSON.stringify({ version: CACHE_VERSION, entries } satisfies CacheFile)
      const path = translationsPath()
      const temp = `${path}.tmp`
      writeFileSync(temp, body, 'utf8')
      renameSync(temp, path)
    } catch (error) {
      note('translations', error)
    }
  }

  function readModel(): { provider: string; model: string } | null {
    try {
      const selection = (ctx.get('agentDefaultModel') as DefaultModelService | undefined)?.currentSelection?.()
      if (!selection || typeof selection !== 'object') return null
      const record = selection as Record<string, unknown>
      if (typeof record.provider !== 'string' || !record.provider) return null
      if (typeof record.model !== 'string' || !record.model) return null
      return { provider: record.provider, model: record.model }
    } catch (error) {
      note('translations:model', error)
      return null
    }
  }

  async function callModel(text: string, signal?: AbortSignal): Promise<string> {
    const model = readModel()
    if (!model) throw new Error('未配置默认模型，无法自动翻译')
    const llm = (() => {
      try {
        return ctx.get('llm') as LlmService | undefined
      } catch {
        return undefined
      }
    })()
    if (typeof llm?.prepareCall !== 'function') throw new Error('llm 服务不可用')
    // 不传 maxTokens:输出预算交给模型自身的默认上限,翻译不再有人为截断。
    const prepared = await llm.prepareCall({ provider: model.provider, model: model.model }, signal)
    if (!prepared || typeof prepared.stream !== 'function' || !prepared.config) throw new Error('llm.prepareCall 返回结构无效')
    let output = ''
    let finish: FinishReasonLike | null = null
    for await (const chunk of prepared.stream({
      ...prepared.config,
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
      system: SYSTEM_PROMPT,
      signal,
    })) {
      const typed = chunk as { type?: unknown; text?: unknown; reason?: unknown }
      if (typed?.type === 'text-delta') {
        output += String(typed.text ?? '')
        continue
      }
      if (typed?.type === 'finish') finish = (typed.reason ?? null) as FinishReasonLike | null
    }
    const failure = finishFailure(finish)
    if (failure !== null) throw new Error(failure)
    const zh = output.trim().replace(/^```(?:json|text)?\s*/i, '').replace(/\s*```$/, '')
    if (!zh) throw new Error('翻译模型没有返回文本')
    return zh
  }

  async function translate(text: string, signal?: AbortSignal): Promise<string> {
    load()
    const source = text.trim()
    if (!source) throw new Error('文本为空')
    if (source.length > MAX_SOURCE_CHARS) throw new Error('文本过长，无法翻译')
    const hit = cache.get(source)
    if (hit) return hit
    const running = inflight.get(source)
    if (running) return running
    const job = callModel(source, signal).then((zh) => {
      cache.set(source, zh)
      dirty = true
      persist()
      return zh
    }).finally(() => {
      inflight.delete(source)
    })
    inflight.set(source, job)
    return job
  }

  return {
    lookup(text: string): string | null {
      load()
      return cache.get(text.trim()) ?? null
    },
    translate,
    dispose(): void {
      persist()
    },
  }
}
