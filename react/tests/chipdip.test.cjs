const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
const path = require('node:path')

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
  const verified = {
    ...offer,
    verified: true,
    status: 'in_stock',
    available: 10
  }
  const second = { url: url + '2', title: 'second' }
  const results = {
    1: { offers: [verified], recommended: url, match: 'exact' },
    3: { offers: [second], recommended: url + '2' },
    4: { offers: [offer], recommended: null }
  }
  const advised = api.advisedOffers(parts, results, { 3: offer })
  assert.deepEqual(advised, { 1: verified, 3: offer })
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
  await api.lookup(parts[0], false, new AbortController().signal, {
    'X-AI-Api-Key': 'secret'
  })
  assert.equal(calls[0][0], './ai/lookup')
  assert.equal(calls[0][1].headers['X-AI-Api-Key'], 'secret')
  assert.deepEqual(JSON.parse(calls[0][1].body), {
    store: 'chipdip',
    name: 'STM32H743ZIT6',
    query: 'STM32H743ZIT6',
    quantity: 1,
    refresh: false
  })

  global.fetch = async () => ({
    ok: false,
    status: 401,
    json: async () => ({ error: 'bad key' })
  })
  await assert.rejects(
    api.lookup(parts[0], false, new AbortController().signal),
    /API-ключ/
  )

  global.fetch = async () => ({
    ok: false,
    status: 429,
    json: async () => ({})
  })
  await assert.rejects(
    api.lookup(parts[0], false, new AbortController().signal),
    /лимит/
  )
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
      false,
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

test('bulk selection requires verified stock for combined quantities and lot size', () => {
  for (const fields of [
    { verified: false },
    { status: 'unchecked' },
    { available: null },
    { available: 4, min_lot: 5 },
    { available: 3 }
  ]) {
    const item = {
      ...offer,
      verified: true,
      status: 'in_stock',
      available: 10,
      ...fields
    }
    const result = { offers: [item], recommended: url, match: 'exact' }
    assert.deepEqual(api.advisedOffers(parts, { 1: result }, { 3: offer }), {
      3: offer
    })
  }
})

test('invalid answer is retryable per row, other errors still stop lookup', async () => {
  const counts = []
  const request = () =>
    api.lookup(
      parts[0],
      false,
      new AbortController().signal,
      {},
      'chipdip',
      n => counts.push(n)
    )
  const replies = [
    [
      502,
      {
        code: 'invalid_answer',
        error: 'Не удалось разобрать ответ',
        api_calls: 1
      }
    ],
    [200, { offers: [offer], api_calls: 1 }],
    [502, { error: 'Нет соединения', api_calls: 2 }]
  ]
  global.fetch = async () => {
    const [status, data] = replies.shift()
    return { ok: status === 200, status, json: async () => data }
  }
  const failed = await request()
  assert.equal(failed.answerError, 'Не удалось разобрать ответ')
  assert.deepEqual(failed.offers, [])
  assert.deepEqual((await request()).offers, [offer])
  await assert.rejects(request(), /Нет соединения/)
  assert.deepEqual(counts, [1, 1, 2])
})
