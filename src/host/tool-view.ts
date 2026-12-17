/**
 * 按会话的工具视图注册表:通过宿主 `ctx.tools.setHosts()` 挂在所选根注册表之上,
 * 在模型声明、工具查找与执行取定义时按档位计划返回占位或隐藏,不往 agent 作用域注册同名定义。
 *
 * 为什么不用 agent 作用域 register:同层 include 进来的工具(如 CUA 的 `cua_run_code`)
 * 与 own 注册在宿主的同一作用域层合并,同名不同定义必然被判歧义并回滚;而执行宿主视图位于
 * 根注册表之上,宿主按视图返回的定义声明、查找与执行,因此可以稳定改写这类工具。
 */
import { isDeferredPlaceholder, withPlaceholder, type ToolDefinitionLike } from './tools.ts'

/** 被包装的根注册表视图(宿主 `setHosts` 通过 `include` 交进来)。 */
export interface ToolViewSource {
  get(name: string, scope?: unknown): unknown
  getAll(scope?: unknown): readonly unknown[]
}

/** 宿主 `ToolRegistry` 的最小面;本视图只提供查找与引入,不持有自己的工具。 */
export interface ToolViewRegistry {
  register(definition: unknown): () => void
  include(source: ToolViewSource): () => void
  get(name: string, scope?: unknown): unknown
  getAll(scope?: unknown): readonly unknown[]
}

/** 视图需要知道的最小计划面。 */
export interface ToolViewPlan {
  readonly hidden: readonly string[]
  readonly deferred: ReadonlyMap<string, string>
}

/** 按工具名从原定义派生视图定义(占位等);返回值对象身份由视图按原定义与摘要缓存。 */
export type DeriveToolView = (name: string, original: unknown, summary: string) => unknown

/** 派生结果还依赖的附加配置(如 ask 的超时设置);变化时缓存失效。 */
export type ToolViewSignature = (name: string) => string

export interface ProfileToolView {
  readonly registry: ToolViewRegistry
  /** 刷新计划;派生回调保持稳定,未变化的工具沿用同一份派生定义(step 准入按对象身份校验)。 */
  updatePlan(plan: ToolViewPlan): void
  /** 读取未经本视图改写的完整工具表(计划输入不能吃自己的占位/隐藏)。 */
  bypass<T>(read: () => T): T
}

export interface ProfileToolViewOptions {
  plan: ToolViewPlan
  derive: DeriveToolView
  signature?: ToolViewSignature
}

export function createProfileToolView(options: ProfileToolViewOptions): ProfileToolView {
  let plan = options.plan
  let hidden = new Set(plan.hidden)
  let source: ToolViewSource | undefined
  let bypassing = 0
  const cache = new Map<string, { original: unknown; summary: string; signature: string; view: unknown }>()

  function rewrite(definition: unknown): unknown {
    if (typeof definition !== 'object' || definition === null) return definition
    const name = (definition as { name?: unknown }).name
    if (typeof name !== 'string' || name.length === 0) return definition
    const summary = plan.deferred.get(name)
    if (summary === undefined) return definition
    // 原定义已经是占位形态时不再套第二层【延迟】。
    if (isDeferredPlaceholder(definition as ToolDefinitionLike)) return definition
    const signature = options.signature?.(name) ?? ''
    const cached = cache.get(name)
    if (cached && cached.original === definition && cached.summary === summary && cached.signature === signature) {
      return cached.view
    }
    let view: unknown
    try {
      view = options.derive(name, definition, summary)
    } catch {
      // 派生失败时退回通用占位:占位形态可以没有专用执行改写,不能没有。
      view = withPlaceholder(definition as ToolDefinitionLike & object, summary)
    }
    cache.set(name, { original: definition, summary, signature, view })
    return view
  }

  const registry: ToolViewRegistry = {
    register(): () => void {
      throw new Error('档位工具视图不持有自己的工具')
    },
    include(roots: ToolViewSource): () => void {
      source = roots
      return () => {
        if (source === roots) source = undefined
      }
    },
    get(name: string, scope?: unknown): unknown {
      if (bypassing > 0) return source?.get(name, scope)
      if (hidden.has(name)) return undefined
      const definition = source?.get(name, scope)
      if (definition === undefined) return undefined
      return rewrite(definition)
    },
    getAll(scope?: unknown): readonly unknown[] {
      const definitions = source?.getAll(scope) ?? []
      if (bypassing > 0) return definitions
      const visible: unknown[] = []
      for (const definition of definitions) {
        const name = typeof definition === 'object' && definition !== null
          ? (definition as { name?: unknown }).name
          : undefined
        if (typeof name === 'string' && hidden.has(name)) continue
        visible.push(rewrite(definition))
      }
      return visible
    },
  }

  return {
    registry,
    updatePlan(next: ToolViewPlan): void {
      plan = next
      hidden = new Set(next.hidden)
    },
    bypass<T>(read: () => T): T {
      bypassing += 1
      try {
        return read()
      } finally {
        bypassing -= 1
      }
    },
  }
}
