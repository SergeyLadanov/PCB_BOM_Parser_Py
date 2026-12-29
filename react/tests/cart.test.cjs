const { before, test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

function load(name, deps = {}) {
  const source = fs.readFileSync(
    path.join(__dirname, '../src/ts', name + '.ts'),
    'utf8'
  )
  const api = {}
  const code = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  }).outputText
  new Function('exports', 'require', code)(api, key => deps[key])
  return api
}

const helpers = load('chipdip')
test('all parser stores have cart access limited to the store origins', async () => {
  const { stores } = await import('../../bom-cart-extension/stores.mjs')
  const manifest = require('../../bom-cart-extension/manifest.json')
  assert.deepEqual(Object.keys(stores).sort(), [...helpers.STORES].sort())
  assert.deepEqual(
    manifest.host_permissions.toSorted(),
    helpers.STORES.map(key => new URL(stores[key].cart).origin + '/*').sort()
  )
})

test('Electronshik URL encoding does not duplicate the same component', async () => {
  const { productKey, parseLines } = await import(
    '../../bom-cart-extension/stores.mjs'
  )
  const url = 'https://www.electronshik.ru/item/Тест/КТ315'
  const encoded = new URL(url).href
  assert.equal(productKey(url), productKey(encoded))
  assert.notEqual(productKey(url), productKey(url + 'А'))
  const line = { ...cartLines(...sample())[0], store: 'dko_electronshik', url }
  assert.deepEqual(parseLines(JSON.stringify([line])), [line])
  assert.throws(() =>
    parseLines(JSON.stringify([line, { ...line, url: encoded }]))
  )
})

let cartLines
before(async () => {
  const stores = await import('../../bom-cart-extension/stores.mjs')
  cartLines = load('cart', {
    './chipdip': helpers,
    '../../../bom-cart-extension/stores.mjs': stores
  }).cartLines
})
const offer = {
  url: 'https://www.chipdip.ru/product/abc-123456',
  title: 'ABC',
  verified: true,
  status: 'in_stock',
  available: 30,
  min_lot: 5,
  step: 3,
  price: 4
}

function sample() {
  const parts = [
    { id: 1, quantity: 3 },
    { id: 2, quantity: 4 }
  ]
  const results = helpers.emptyStoreMap(() => ({}))
  const selected = helpers.emptyStoreMap(() => ({}))
  for (const { id } of parts) {
    selected.chipdip[id] = offer
    results.chipdip[id] = {
      offers: [{ ...offer }],
      recommended: offer.url,
      match: 'exact'
    }
  }
  return [parts, results, selected]
}

test('Elitan keeps the selected lot and flags conflicting lots', async () => {
  const { parseLines } = await import('../../bom-cart-extension/stores.mjs')
  const [parts, results, selected] = sample()
  const lotId = 'a'.repeat(32)
  const url = 'https://www.elitan.ru/price/item410022'
  for (const { id } of parts) {
    delete selected.chipdip[id]
    const item = { ...offer, url, lot_id: lotId }
    results.elitan[id] = { offers: [item], recommended: url, match: 'exact' }
    selected.elitan[id] = item
  }
  const [line] = cartLines(parts, results, selected)
  assert.equal(line.problem, '')
  assert.equal(parseLines(JSON.stringify([line]))[0].lotId, lotId)
  assert.throws(() =>
    parseLines(JSON.stringify([{ ...line, lotId: 'invalid' }]))
  )
  selected.elitan[2].lot_id = 'b'.repeat(32)
  assert.match(cartLines(parts, results, selected)[0].problem, /Обновите/)
})

test('cart applies minimum and step once to summed selections', () => {
  const args = sample()
  const lines = cartLines(...args)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].requested, 7)
  assert.equal(lines[0].quantity, 8)
  assert.equal(lines[0].review, false)
  args[0][0].quantity = 0
  assert.equal(cartLines(...args)[0].quantity, 5)
})
test('Chipdip aliases share the required quantity, lot and stock limit', async () => {
  const { parseLines } = await import('../../bom-cart-extension/stores.mjs')
  const args = sample()
  const url = 'https://www.chipdip.ru/product0/new-123456'
  const alias = { ...offer, url }
  args[1].chipdip[2] = { offers: [alias], recommended: url, match: 'exact' }
  args[2].chipdip[2] = alias
  const lines = cartLines(...args)
  assert.equal(lines.length, 1)
  assert.equal(lines[0].requested, 7)
  assert.equal(lines[0].quantity, 8)
  assert.equal(lines[0].review, false)
  assert.throws(() =>
    parseLines(JSON.stringify([...lines, { ...lines[0], url }]))
  )
  alias.available = 7
  assert.match(cartLines(...args)[0].problem, /Недостаточно/)
})
test('cart uses current availability and blocks stale or missing selections', () => {
  const args = sample()
  const lookup = args[1].chipdip[2]
  lookup.offers[0].available = 7
  assert.match(cartLines(...args)[0].problem, /Недостаточно/)
  lookup.stale = true
  assert.match(cartLines(...args)[0].problem, /Обновите/)
  delete args[1].chipdip[2]
  assert.match(cartLines(...args)[0].problem, /Обновите/)
})
test('cart flags alternatives and unverified selections', () => {
  const args = sample()
  args[1].chipdip[1].offers[0].verified = false
  assert.equal(cartLines(...args)[0].review, true)
  args[2].elitan[1] = { ...offer, url: 'https://www.elitan.ru/price/item123' }
  const lines = cartLines(...args)
  assert.equal(lines.length, 2)
  assert.ok(lines.every(line => line.alternative))
})
test('extension checks store, canonical URL, duplicate lines and quantity independently', async () => {
  const { parseLines } = await import('../../bom-cart-extension/stores.mjs')
  const [line] = cartLines(...sample())
  const parse = lines => parseLines(JSON.stringify(lines))
  assert.deepEqual(parse([line]), [line])
  assert.throws(() => parse([line, line]))
  for (const patch of [
    { quantity: 7 },
    { quantity: 100001 },
    { quantity: 0 },
    { store: 'elitan' },
    { url: offer.url + '?x=1' },
    { url: 'https://www.chipdip.ru/product/..' },
    { url: 'https://www.chipdip.ru.example.org/product/abc' }
  ]) {
    assert.throws(() => parse([{ ...line, ...patch }]))
  }
})

test('Chipdip matches the same article across slugs without trusting other sites or IDs', async () => {
  const { productKey } = await import('../../bom-cart-extension/stores.mjs')
  const key = productKey(offer.url)
  assert.equal(
    productKey('https://www.chipdip.ru/product0/new-123456/?source=cart'),
    key
  )
  assert.notEqual(productKey(offer.url.replace('123456', '123457')), key)
  assert.notEqual(productKey(offer.url.replace('/product/', '/news/')), key)
  assert.notEqual(productKey(offer.url.replace('.ru/', '.ru.example/')), key)
})
