const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
const path = require('node:path')
const vm = require('node:vm')

const src = fs.readFileSync(
  path.join(__dirname, '../src/ts/chipdip.ts'),
  'utf8'
)
const api = {}
new Function(
  'exports',
  ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  }).outputText
)(api)
const url =
  'https://www.chipdip.ru/product/stm32h743zit6-st-microelectronics-8003138336'
const offer = { url, title: 'STM32H743ZIT6, Микроконтроллер' }
const parts = [1, 3, 4].map(id => ({
  id,
  name: 'STM32H743ZIT6',
  query: 'STM32H743ZIT6',
  quantity: id
}))

test('one query per unique part, only selected rows contribute to the cart', () => {
  assert.equal(api.groupParts(parts).length, 1)
  const selections = { 1: offer, 4: offer }
  assert.deepEqual(api.collectCart(parts, selections), [
    { ...offer, quantity: 5 }
  ])
  assert.deepEqual(
    api.collectCart([{ ...parts[2], quantity: 20 }], selections),
    [{ ...offer, quantity: 20 }]
  )
  assert.deepEqual(api.collectCart(parts, {}), [])
  assert.equal(api.specLine(api.partNumber(offer.title), 5), 'STM32H743ZIT6\t5')
  assert.equal(api.specLine('10\tкОм\n0603', 2), '10 кОм 0603\t2')
})

test('separate offers for same MPN and invalid cart quantities', () => {
  assert.equal(
    api.collectCart(parts, { 1: offer, 4: { ...offer, url: url + '2' } })
      .length,
    2
  )
  for (const quantity of [0, -1, 1.1, Number.MAX_SAFE_INTEGER]) {
    assert.equal(
      api.collectCart([{ ...parts[0], quantity }, parts[2]], {
        1: offer,
        4: offer
      }),
      null
    )
  }
})

test('AI advice fills only rows without a manual choice', () => {
  const second = { url: url + '2', title: 'second' }
  const results = {
    1: { offers: [offer], recommended: url },
    3: { offers: [second], recommended: url + '2' },
    4: { offers: [offer], recommended: null }
  }
  const advised = api.advisedOffers(parts, results, { 3: offer })
  assert.deepEqual(advised, { 1: offer, 3: offer })
  assert.deepEqual(
    api.advisedOffers([{ ...parts[0], quantity: 0 }], results, {}),
    {}
  )
})

test('lookup sends store, headers and reports limit errors', async () => {
  const calls = []
  global.fetch = async (requestUrl, init) => {
    calls.push([requestUrl, init])
    return { ok: true, json: async () => ({ offers: [], recommended: null }) }
  }
  await api.lookup(parts[0], undefined, new AbortController().signal, {
    'X-AI-Api-Key': 'secret'
  })
  assert.equal(calls[0][0], './ai/lookup')
  assert.equal(calls[0][1].headers['X-AI-Api-Key'], 'secret')
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    store: 'chipdip',
    name: 'STM32H743ZIT6',
    query: 'STM32H743ZIT6'
  })

  global.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: 'bad key' })
  })
  await assert.rejects(
    api.lookup(parts[0], [], new AbortController().signal),
    /API-ключ/
  )

  global.fetch = async () => ({
    ok: false,
    status: 429,
    json: async () => ({})
  })
  await assert.rejects(
    api.lookup(parts[0], [], new AbortController().signal),
    /лимит/
  )
})

const worker = fs.readFileSync(
  path.join(__dirname, '../../chipdip-extension/worker.js'),
  'utf8'
)
function storePage() {
  const field = {
    id: 'qty_8003138336',
    dataset: { itemid: '8003138336', min: '1', step: '1' },
    maxLength: 4,
    isConnected: true,
    dispatchEvent() {}
  }
  const badge = { innerText: '0' }
  const button = {
    innerText: 'Добавить в корзину',
    offsetWidth: 120,
    isConnected: true,
    click() {
      badge.innerText = '1'
    }
  }
  const page = {
    Event,
    URL,
    location: new URL(url),
    setTimeout: fn => fn(),
    chrome: { runtime: { onMessage: { addListener() {} } } },
    document: {
      querySelector: selector =>
        ({
          '#ordering input.ordering__value_quantity': field,
          '#ordering button.add2cart': button,
          '#topbox_cart_qty': badge
        })[selector]
    }
  }
  vm.runInNewContext(worker, page)
  return { page, field, button, badge }
}

test('cart acts on the intended product and checks the quantity before clicking', async () => {
  const { page, field, badge } = storePage()
  await page.addProduct(url + '2', 5)
  await page.addProduct(url, 10000)
  field.dataset.step = '2'
  await page.addProduct(url, 2)
  assert.equal(badge.innerText, '0')
  await page.addProduct(url, 5)
  assert.equal(field.value, '5')
  assert.equal(badge.innerText, '1')
})

test('stop on uncertain cart outcome without retrying', async () => {
  const { page, button } = storePage()
  let clicks = 0
  button.click = () => clicks++
  page.visit = async (url, fn, args) => fn(...args)
  page.chrome.tabs = { create() {} }
  const result = await page.run({
    action: 'cart',
    items: [
      { url, quantity: 1 },
      { url: url + '2', quantity: 2 }
    ]
  })
  assert.equal(clicks, 1)
  assert.match(result.results[0], /Нет подтверждения/)
  assert.equal(result.results.length, 1)
})

test('search returns links and descriptions from store result rows', () => {
  const { page } = storePage()
  page.location = new URL(
    'https://www.chipdip.ru/search?searchtext=STM32H743ZIT6'
  )
  page.document.querySelectorAll = () => [
    {
      innerText: offer.title,
      href: url,
      closest: () => ({ innerText: offer.title + '\nST' })
    }
  ]
  const [result] = page.readOffers()
  assert.equal(result.url, url)
  assert.equal(result.info, 'ST')
})

test('lookup counts server attempts on success, cache hits and errors', async () => {
  const counts = []
  for (const [ok, api_calls] of [
    [true, 2],
    [true, 0],
    [false, 1]
  ]) {
    global.fetch = async () => ({
      ok,
      status: ok ? 200 : 401,
      json: async () => ({ api_calls })
    })
    const promise = api.lookup(
      parts[0],
      [],
      new AbortController().signal,
      {},
      'chipdip',
      n => counts.push(n)
    )
    if (ok) await promise
    else await assert.rejects(promise, /API-ключ/)
  }
  assert.deepEqual(counts, [2, 0, 1])
})

test('extension reads commercial terms without choosing a price tier', () => {
  const { page, field } = storePage()
  field.dataset.min = '10'
  field.dataset.step = '5'
  const ordering = {
    innerText: 'В наличии 30 шт.\nСрок поставки: 2 дня\n1 250,55 ₽',
    querySelector: () => field
  }
  page.document.querySelector = selector =>
    ({
      '#content_main h1': { innerText: offer.title },
      '#ordering': ordering
    })[selector]
  const [item] = page.readOffers()
  assert.equal(item.min_lot, 10)
  assert.equal(item.step, 5)
  assert.equal(item.price, 1250.55)
  assert.equal(item.stock, 'В наличии 30 шт.')
  assert.equal(item.delivery, 'Срок поставки: 2 дня')
  ordering.innerText += '\n1 100 ₽'
  assert.equal(page.readOffers()[0].price, undefined)
})

test('cancelling extension search stops waiting for a result', async () => {
  global.window = new EventTarget()
  const task = new AbortController()
  const pending = api.extensionRequest('search', ['STM32'], task.signal)
  task.abort()
  await assert.rejects(pending, { name: 'AbortError' })
})
