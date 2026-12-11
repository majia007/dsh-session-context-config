/** 面板显示偏好（卡片折叠态、自动注入条目光开关）：存储缺失、损坏或值类型不对时
 *  必须回落到默认（展开 / 显示），坏值不许被当成布尔真值读出来。 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { readPref, writePref } from '../src/client/panel/prefs.ts'

const KEY = 'dsh-session-context-config:panel-prefs'

function fakeStorage(initial) {
  const map = new Map(Object.entries(initial ?? {}))
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
    removeItem: (key) => { map.delete(key) },
    clear: () => { map.clear() },
    key: (index) => [...map.keys()][index] ?? null,
    get length() { return map.size },
  }
}

/** 每个用例自己装 / 卸 localStorage：Node 里本来没有（或只是实验性全局）。 */
function withStorage(initial, run) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = fakeStorage(initial)
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true })
  try {
    run(storage)
  } finally {
    if (saved === undefined) delete globalThis.localStorage
    else Object.defineProperty(globalThis, 'localStorage', saved)
  }
}

test('没有 localStorage 时读缺省值、写入不抛错', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  delete globalThis.localStorage
  try {
    assert.equal(readPref('card:系统提示词', true), true)
    assert.equal(readPref('sections:auto', true), true)
    assert.doesNotThrow(() => writePref('sections:auto', false))
  } finally {
    if (saved !== undefined) Object.defineProperty(globalThis, 'localStorage', saved)
  }
})

test('写入后能读回，且不同键互不影响', () => {
  withStorage(undefined, (storage) => {
    writePref('card:系统提示词', false)
    writePref('group:files', false)
    assert.equal(readPref('card:系统提示词', true), false)
    assert.equal(readPref('group:files', true), false)
    assert.equal(readPref('card:运行时上下文快照', true), true)
    const dump = JSON.parse(storage.getItem(KEY))
    assert.deepEqual(dump, { 'card:系统提示词': false, 'group:files': false })
  })
})

test('存储里是坏 JSON 时回落缺省值', () => {
  withStorage({ [KEY]: '{不是 JSON' }, () => {
    assert.equal(readPref('sections:auto', true), true)
    assert.equal(readPref('sections:auto', false), false)
  })
})

test('值不是布尔时回落缺省值（外部改坏 / 旧格式）', () => {
  withStorage({ [KEY]: JSON.stringify({ 'sections:auto': 1, 'card:系统提示词': 'false', 'group:mcp': null }) }, () => {
    assert.equal(readPref('sections:auto', true), true)
    assert.equal(readPref('card:系统提示词', true), true)
    assert.equal(readPref('group:mcp', true), true)
  })
})

test('存储不可写时只影响记忆，不抛错', () => {
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    writable: true,
    value: { getItem() { return null }, setItem() { throw new Error('QuotaExceededError') } },
  })
  try {
    assert.doesNotThrow(() => writePref('card:系统提示词', false))
    assert.equal(readPref('card:系统提示词', true), true)
  } finally {
    if (saved === undefined) delete globalThis.localStorage
    else Object.defineProperty(globalThis, 'localStorage', saved)
  }
})
