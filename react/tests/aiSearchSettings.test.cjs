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

test('Excel stores AI columns independently and exports only enabled selections in row order', () => {
  const { STORES, emptyStoreMap } = loadModule('chipdip')
  const { excelCardExport } = loadModule('api')
  const storage = new StorageSettings()
  for (const store of STORES)
    assert.ok(storage.ExcelColumns.includes('ai_' + store))
  storage.ExcelColumns = ['store_chipdip', 'ai_elitan', 'ai_platan']
  const columns = new StorageSettings().ExcelColumns
  assert.ok(!columns.includes('ai_chipdip'))
  assert.ok(!columns.includes('store_elitan'))
  const selected = emptyStoreMap(() => ({}))
  selected.chipdip[5] = { url: 'disabled' }
  selected.elitan[2] = { url: 'deleted' }
  selected.elitan[5] = { url: 'chosen' }
  const rows = [{ Id: 3 }, { Id: 5 }]
  const cards = excelCardExport(columns, rows, selected)
  assert.equal(cards.counts.elitan, 1)
  assert.equal(cards.counts.chipdip, 1)
  assert.equal(cards.counts.platan, 0)
  assert.equal(cards.selected, 2)
  assert.equal(cards.included, 1)
  assert.deepEqual(cards.urls, {
    elitan: [null, 'chosen']
  })
  const disabled = excelCardExport(['store_chipdip'], rows, selected)
  assert.equal(disabled.included, 0)
  assert.deepEqual(disabled.urls, {})
})

test('legacy Excel settings enable cards only for previously enabled stores', () => {
  const legacy = ['designator', 'store_chipdip', 'store_platan']
  data.set('excel_export_columns', JSON.stringify(legacy))
  const storage = new StorageSettings()
  const required = ['number', 'source_name', 'quantity']
  const initial = storage.ExcelColumns
  storage.LoadConfig()
  data.set('excel_export_columns', '[]')
  assert.deepEqual(new StorageSettings().ExcelColumns, initial)
  assert.deepEqual(
    new Set(storage.ExcelColumns),
    new Set([...required, ...legacy, 'ai_chipdip', 'ai_platan'])
  )
  storage.ExcelColumns = legacy
  storage.LoadConfig()
  assert.deepEqual(
    new Set(new StorageSettings().ExcelColumns),
    new Set([...required, ...legacy])
  )
})

test('unversioned settings with explicit AI columns keep independent choices', () => {
  data.set(
    'excel_export_columns',
    JSON.stringify(['store_chipdip', 'ai_elitan'])
  )
  const columns = new StorageSettings().ExcelColumns
  assert.ok(columns.includes('ai_elitan'))
  assert.ok(!columns.includes('ai_chipdip'))
})

test('enabling AI columns does not select products', () => {
  const { emptyStoreMap } = loadModule('chipdip')
  const { excelCardExport } = loadModule('api')
  const columns = new StorageSettings().ExcelColumns
  const selected = emptyStoreMap(() => ({}))
  const preview = () =>
    excelCardExport(columns, [{ Id: 1 }, { Id: 2 }], selected)
  assert.equal(preview().included, 0)
  assert.deepEqual(preview().urls, {})
  selected.elitan[1] = { url: 'chosen' }
  assert.equal(preview().included, 1)
  assert.deepEqual(preview().urls, { elitan: ['chosen', null] })
  delete selected.elitan[1]
  assert.equal(preview().selected, 0)
  assert.deepEqual(preview().urls, {})
})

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
