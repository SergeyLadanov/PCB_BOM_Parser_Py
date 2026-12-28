const assert = require('node:assert/strict')
const { test, beforeEach } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

function loadModule(name) {
  const file = path.join(__dirname, '../src/ts', name + '.ts')
  const compiled = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  })
  const exports = {}
  new Function('exports', 'require', compiled.outputText)(exports, loadModule)
  return exports
}

const { StorageSettings } = loadModule('StorageSettings')
const data = new Map()
Object.defineProperty(global, 'localStorage', {
  value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: key => data.delete(key)
  }
})
beforeEach(() => data.clear())

test('AI search settings are opt-in and independent of BOM and filters', () => {
  const storage = new StorageSettings()
  storage.SaveBom = true
  storage.SaveFilter = true
  const defaults = storage.AiSearch
  assert.equal(storage.SaveAiSearch, false)
  assert.ok(Object.values(defaults.checked).every(Boolean))
  assert.equal(defaults.visible, false)
  assert.equal(defaults.autoExpand, false)

  storage.AiSearch = { ...defaults, visible: true }
  assert.equal(data.has('ai_search_settings'), false)
  assert.deepEqual(new StorageSettings().AiSearch, defaults)
})

test('AI search restores all choices until saving is turned off', () => {
  const storage = new StorageSettings()
  const defaults = storage.AiSearch
  const settings = {
    checked: { ...defaults.checked, chipdip: false, platan: false },
    visible: true,
    autoExpand: true
  }
  storage.SaveAiSearch = true
  storage.AiSearch = settings
  const restored = new StorageSettings()
  assert.equal(restored.SaveAiSearch, true)
  assert.deepEqual(restored.AiSearch, settings)

  restored.SaveAiSearch = false
  assert.equal(data.has('ai_search_settings'), false)
  assert.equal(new StorageSettings().SaveAiSearch, false)
  assert.deepEqual(storage.AiSearch, defaults)
})

test('invalid settings fall back to defaults and unknown stores are ignored', () => {
  const storage = new StorageSettings()
  const defaults = storage.AiSearch
  storage.SaveAiSearch = true
  data.set('ai_search_settings', '{')
  assert.deepEqual(storage.AiSearch, defaults)
  data.set(
    'ai_search_settings',
    JSON.stringify({
      checked: { elitan: false, platan: 'false', removed: true },
      visible: 'false',
      autoExpand: true
    })
  )
  assert.deepEqual(storage.AiSearch, {
    checked: { ...defaults.checked, elitan: false },
    visible: false,
    autoExpand: true
  })
})
