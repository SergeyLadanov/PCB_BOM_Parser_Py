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

test('one query per unique part', () => {
  assert.equal(api.groupParts(parts).length, 1)
})

test('all supported stores have labels, search links and empty maps', () => {
  assert.deepEqual(api.STORES, [
    'chipdip',
    'elitan',
    'platan',
    'promelec',
    'dko_electronshik'
  ])
  assert.equal(
    api.storeSearchUrl('platan', 'R 1'),
    'https://www.platan.ru/cgi-bin/qwery_i.pl?code=R%201'
  )
  assert.equal(
    api.storeSearchUrl('promelec', 'R 1'),
    'https://www.promelec.ru/search/?query=R%201'
  )
  assert.equal(
    api.storeSearchUrl('dko_electronshik', 'R 1'),
    'https://www.electronshik.ru/search?query=R%201'
  )
  const map = api.emptyStoreMap(() => ({}))
  assert.deepEqual(Object.keys(map), api.STORES)
  map.chipdip.kept = true
  assert.equal(map.elitan.kept, undefined)
})

function parallelQueue() {
  const rows = Array.from({ length: 7 }, (_, id) => ({
    ...parts[0],
    id,
    name: 'R' + id
  }))
  const empty = { chipdip: {}, elitan: {} }
  return api.searchQueue(rows, ['chipdip', 'elitan'], empty, empty)
}

test('five rows start both stores and release a slot only after both replies', async () => {
  const controller = new AbortController()
  const started = []
  const done = api.runSearchQueue(parallelQueue(), controller, job => {
    return new Promise(resolve => started.push({ job, resolve }))
  })
  assert.equal(started.length, 10)
  started[7].resolve()
  await new Promise(setImmediate)
  assert.equal(started.length, 10)
  started[6].resolve()
  await new Promise(setImmediate)
  assert.deepEqual(
    started.slice(10).map(({ job }) => [job.group[0].id, job.store]),
    [
      [5, 'chipdip'],
      [5, 'elitan']
    ]
  )
  controller.abort()
  started.forEach(item => item.resolve())
  await done
  assert.equal(started.length, 12)
})

test('shared requests run once even with distinct catalog terms', async () => {
  const rows = parts.map(p => ({ ...p, elitanQuery: String(p.id) }))
  const empty = { chipdip: {}, elitan: {} }
  const queue = api.searchQueue(rows, ['chipdip', 'elitan'], empty, empty)
  const started = []
  await api.runSearchQueue(queue, new AbortController(), async job => {
    started.push(job)
  })
  assert.deepEqual(started, queue)
})

test('invalid part leaves both stores and pending rows running', async t => {
  const controller = new AbortController()
  const queue = parallelQueue()
  const results = []
  t.mock.method(global, 'fetch', async (_, { body }) => {
    const { name } = JSON.parse(body)
    const ok = name !== 'R0'
    return {
      ok,
      status: ok ? 200 : 400,
      json: async () =>
        ok ? { offers: [offer] } : { code: 'invalid_part', error: 'Длина' }
    }
  })
  await api.runSearchQueue(queue, controller, async ({ group, store }) => {
    results.push(
      await api.lookup(group[0], false, controller.signal, {}, store)
    )
  })
  assert.equal(controller.signal.aborted, false)
  assert.equal(results.filter(r => r.answerError === 'Длина').length, 2)
  assert.equal(results.filter(r => r.offers.length).length, 12)
})

test('shared failure aborts other stores and stops pending rows', async () => {
  const controller = new AbortController()
  let started = 0
  const done = api.runSearchQueue(parallelQueue(), controller, async () => {
    if (++started === 1) throw new Error('quota')
    if (started > 2) return
    await new Promise(resolve =>
      controller.signal.addEventListener('abort', resolve)
    )
  })
  await assert.rejects(done, /quota/)
  assert.equal(controller.signal.aborted, true)
  assert.equal(started, 10)
})

test('Elitan shows the assessment beside the offer outside details', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const cell = {}
  const source = fs.readFileSync(
    path.join(__dirname, '../src/forms/ChipdipCell.tsx'),
    'utf8'
  )
  new Function(
    'exports',
    'require',
    ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        jsx: ts.JsxEmit.ReactJSX,
        target: ts.ScriptTarget.ES2020
      }
    }).outputText
  )(cell, name => (name === '../ts/chipdip' ? api : require(name)))
  const item = {
    title: 'STM32H743ZIT6@ST',
    url: 'https://www.elitan.ru/price/item17',
    verified: false
  }
  const render = result =>
    renderToStaticMarkup(
      React.createElement(cell.default, {
        store: 'elitan',
        part: parts[0],
        result: { offers: [item], ...result }
      })
    ).split('<details')[0]
  const positive = render({ suggested: item.url })
  assert.match(positive, /Подходит по мнению ИИ/)
  assert.match(positive, /наличие не проверено/)
  assert.match(render({}), /ИИ не подтвердил совпадение/)
  assert.match(
    render({ assessment_failed: true }),
    /Не удалось получить оценку ИИ/
  )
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

test('search queues all positive rows in both stores, without a batch cap', () => {
  const rows = Array.from({ length: 14 }, (_, id) => ({
    id,
    name: 'R' + id,
    query: 'R' + id,
    quantity: id
  }))
  const empty = { chipdip: {}, elitan: {} }
  const queue = api.searchQueue(rows, ['chipdip', 'elitan'], empty, empty)
  assert.equal(queue.length, 26)
  assert.deepEqual(
    queue.slice(-2).map(job => [job.store, job.group[0].id]),
    [
      ['chipdip', 13],
      ['elitan', 13]
    ]
  )
  assert.deepEqual(api.searchQueue(rows, [], empty, empty), [])
})

test('resume skips only completed or selected store rows and separates catalog terms', () => {
  const rows = parts.map(p => ({ ...p, elitanQuery: 'term' + p.id }))
  const results = {
    chipdip: { 1: { offers: [] } },
    elitan: { 3: { offers: [offer] } }
  }
  const selected = { chipdip: {}, elitan: { 4: offer } }
  const queue = api.searchQueue(rows, ['chipdip', 'elitan'], results, selected)
  assert.deepEqual(
    queue.map(job => [job.store, job.group.map(p => p.id)]),
    [
      ['chipdip', [3, 4]],
      ['elitan', [1]]
    ]
  )
  assert.equal(
    api.searchQueue(rows, ['elitan'], results, { elitan: {} }).length,
    2
  )
})
