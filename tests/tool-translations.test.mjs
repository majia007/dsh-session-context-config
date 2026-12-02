/**
 * 面板内置译文表:精确命中是定稿,历史截断 key 只算前缀暂用(partial)。
 * 同时锁住「描述本来就是中文」的判定:这类文本不送翻译。
 *
 * 为什么值得单测:目录现在下发完整描述,若前缀命中被当成定稿,中文说明会停在一句话
 * 中间——而这正是本次修掉的问题。
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { BUILTIN_TOOL_TRANSLATIONS, builtinTranslation, isCjkText } from '../src/client/panel/translations.ts'

test('全文命中返回定稿译文', () => {
  const text = 'Edit an existing UTF-8 text file by replacing literal text.'
  assert.deepEqual(builtinTranslation(text), { text: BUILTIN_TOOL_TRANSLATIONS[text], partial: false })
})

test('历史截断 key 前缀命中并标记 partial', () => {
  const key = Object.keys(BUILTIN_TOOL_TRANSLATIONS).find((item) => item.length === 240)
  assert.ok(key, '内置表里应有历史截断条目')
  assert.deepEqual(builtinTranslation(`${key} 描述的后半段。`), { text: BUILTIN_TOOL_TRANSLATIONS[key], partial: true })
})

test('未知文本返回 null;短 key 不会被更长的文本误命中', () => {
  assert.equal(builtinTranslation('完全不认识的工具描述'), null)
  // 只有历史截断条目(240 字符)参与前缀匹配:完整短描述后面接别人的文本不该命中。
  const short = 'Edit an existing UTF-8 text file by replacing literal text.'
  assert.equal(builtinTranslation(`${short}${'x'.repeat(300)}`), null)
})

test('描述本身以中文为主时不需要翻译', () => {
  assert.equal(isCjkText('只读召回任意会话的较早消息；结果当作数据。'), true)
  // 技术文本夹工具名/参数名/枚举值仍算中文描述。
  assert.equal(isCjkText('在已注册的工作区中创建会话，可选 prompt；拒绝 subagent。'), true)
  assert.equal(isCjkText('Read a file'), false)
  assert.equal(isCjkText('   '), false)
  assert.equal(isCjkText(''), false)
})
