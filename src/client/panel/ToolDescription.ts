/** 工具说明单元格:默认显示中文,可切回原文。未知描述自动按需翻译(带 loading 与失败重试)。 */
import { createElement as h, useCallback, useEffect, useState, type ReactElement } from 'react'
import { builtinTranslation, isCjkText } from './translations.ts'
import { readToolLang, translateToolText, writeToolLang, type ToolLang } from './tool-language.ts'
import styles from './panel.module.css'

interface Translation {
  /** 译文对应的原始文本:文本一变就作废,避免显示对不上的旧译文。 */
  src: string
  text: string
}

interface TranslationError {
  /** 失败对应的原始文本:文本变化后旧错误自动作废,避免挂在别的描述下。 */
  src: string
  message: string
}

export function ToolDescription({ name, text }: { name: string; text: string }): ReactElement {
  const [lang, setLang] = useState<ToolLang>(() => readToolLang(name))
  const [translation, setTranslation] = useState<Translation | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationError | null>(null)
  // 描述本来就是中文(第三方工具可以直接用中文写):直接显示,不查译文、也不给「文A」。
  const native = isCjkText(text)
  const builtin = native ? null : builtinTranslation(text)
  const cached = translation !== null && translation.src === text ? translation.text : null
  const zh = native ? text : cached ?? builtin?.text ?? null
  // 内置译文只覆盖到历史截断点:先显示它,同时在后台补翻全文(静默,失败就保留这段译文)。
  const provisional = !native && cached === null && builtin?.partial === true
  const showing = lang === 'zh' && zh !== null ? zh : text
  const activeError = !native && lang === 'zh' && zh === null && error !== null && error.src === text ? error.message : null

  const ensure = useCallback(async (silent = false): Promise<void> => {
    if (!silent) {
      setBusy(true)
      setError(null)
    }
    try {
      const value = await translateToolText(text)
      setTranslation({ src: text, text: value })
    } catch (caught) {
      // 原因必须写出来:只说「翻译失败」分不清是没配默认模型、文本超长还是模型侧报错。
      if (!silent) setError({ src: text, message: reasonOf(caught) })
    } finally {
      if (!silent) setBusy(false)
    }
  }, [text])

  // 默认语言是中文:没有译文时挂载即翻译;历史内置译文只覆盖前缀时静默补翻全文。
  // 用户切到原文后不再自动触发;描述本来就是中文时整条翻译链路都不走。
  useEffect(() => {
    if (native || lang !== 'zh') return
    if (zh === null) void ensure()
    else if (provisional) void ensure(true)
  }, [native, lang, text, zh, provisional, ensure])

  function onClick(): void {
    if (lang === 'zh') {
      // 翻译失败/未完成时按钮用于重试,而不是切回原文。
      if (zh === null) {
        void ensure()
        return
      }
      setLang('source')
      writeToolLang(name, 'source')
      return
    }
    setLang('zh')
    writeToolLang(name, 'zh')
    if (zh === null) void ensure()
  }

  const actionLabel = lang === 'zh' ? (zh === null ? '重试翻译' : '显示原文') : '翻译为中文'

  return h(
    'span',
    { className: styles.zh },
    // 描述与「文A」固定在同一行(不折行),失败原因单独占下一行——直接在 .zh 上 flex-wrap
    // 会让多行描述把「文A」挤到下一行。
    h(
      'span',
      { className: styles.zhLine },
      h('span', { className: styles.zhText }, showing),
      native
        ? null
        : h(
            'button',
            {
              type: 'button',
              className: styles.trBtn,
              'data-busy': busy ? '1' : undefined,
              disabled: busy,
              title: actionLabel,
              'aria-label': actionLabel,
              onClick,
            },
            busy ? '翻译中…' : '文A',
          ),
    ),
    activeError === null
      ? null
      : h('span', { className: styles.trErr, title: `${activeError}（可再点一次重试）` }, `翻译失败：${activeError}`),
  )
}

/** 错误对象转一行文案:面板把原因原样显示出来,不做二次包装。 */
function reasonOf(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? '')
  return message.trim() === '' ? '未知错误' : message.trim()
}
