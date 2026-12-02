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

export function ToolDescription({ name, text }: { name: string; text: string }): ReactElement {
  const [lang, setLang] = useState<ToolLang>(() => readToolLang(name))
  const [translation, setTranslation] = useState<Translation | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // 描述本来就是中文(第三方工具可以直接用中文写):直接显示,不查译文、也不给「文A」。
  const native = isCjkText(text)
  const builtin = native ? null : builtinTranslation(text)
  const cached = translation !== null && translation.src === text ? translation.text : null
  const zh = native ? text : cached ?? builtin?.text ?? null
  // 内置译文只覆盖到历史截断点:先显示它,同时在后台补翻全文(静默,失败就保留这段译文)。
  const provisional = !native && cached === null && builtin?.partial === true
  const showing = lang === 'zh' && zh !== null ? zh : text

  const ensure = useCallback(async (silent = false): Promise<void> => {
    if (!silent) {
      setBusy(true)
      setFailed(false)
    }
    try {
      const value = await translateToolText(text)
      setTranslation({ src: text, text: value })
    } catch {
      if (!silent) setFailed(true)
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

  return h(
    'span',
    { className: styles.zh },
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
            title: lang === 'zh' ? '显示原文' : '翻译为中文',
            'aria-label': lang === 'zh' ? '显示原文' : '翻译为中文',
            onClick,
          },
          busy ? '翻译中…' : '文A',
        ),
    failed ? h('span', { className: styles.trErr, title: '翻译失败，可再点一次重试' }, '翻译失败') : null,
  )
}
