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

test('Platan uses Windows-1251 for Russian searches and escapes URL delimiters', () => {
  const title = 'Резистор 10 кОм +5% & Ёё'
  assert.equal(
    api.storeSearchUrl('platan', title),
    'https://www.platan.ru/cgi-bin/qwery_i.pl?code=' +
      '%D0%E5%E7%E8%F1%F2%EE%F0%2010%20%EA%CE%EC%20%2B5%25%20%26%20%A8%B8'
  )
  assert.equal(
    api.storeSearchUrl('promelec', title),
    'https://www.promelec.ru/search/?query=' + encodeURIComponent(title)
  )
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

function renderComponent(name, props) {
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
  return renderToStaticMarkup(React.createElement(cell[name], props))
}

function renderCell(store, result, props = {}) {
  return renderComponent('default', {
    store,
    part: parts[0],
    result,
    ...props
  }).split('<details')[0]
}

test('collapsed AI results count all offers without rendering store cards', () => {
  const html = renderComponent('AiSummary', {
    expanded: false,
    entries: [
      { store: 'chipdip', result: { offers: [offer] }, chosen: offer },
      { store: 'elitan', result: { offers: [offer, offer] } },
      { store: 'platan', result: { offers: [] } }
    ]
  })
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /Карточки · 3/)
  assert.match(html, /Выбрано: 1/)
  assert.doesNotMatch(html, /STM32|<a |<input/)
})

test('a match in another store does not validate a manual selection', () => {
  const other = { ...offer, url: 'other', verified: false }
  const entries = [
    {
      store: 'chipdip',
      result: { offers: [offer], recommended: url, match: 'exact' }
    },
    { store: 'elitan', result: { offers: [other] } }
  ]
  assert.match(renderComponent('AiSummary', { entries }), /Точное совпадение/)
  entries[1].chosen = other
  const html = renderComponent('AiSummary', { entries })
  assert.doesNotMatch(html, /Точное совпадение/)
  assert.match(html, /Проверьте выбор/)
})

test('collapsed summary warns when refreshed stock cannot confirm the selection', () => {
  const chosen = { ...offer, verified: true, status: 'in_stock', available: 10 }
  const summary = fields =>
    renderComponent('AiSummary', {
      expanded: false,
      entries: [
        {
          store: 'elitan',
          chosen,
          result: { offers: [{ ...chosen, ...fields }] }
        }
      ]
    })
  assert.doesNotMatch(summary({}), /Проверьте выбор/)
  for (const fields of [
    { status: 'short', required: 20 },
    { status: 'order' },
    { status: 'unknown' },
    { available: null },
    { aggregate: true }
  ])
    assert.match(summary(fields), /Проверьте выбор/)
})

test('AI summary distinguishes empty, manual, stale and failed searches', () => {
  const summary = (fields, chosen) =>
    renderComponent('AiSummary', {
      expanded: true,
      entries: [{ store: 'chipdip', result: { offers: [], ...fields }, chosen }]
    })
  assert.match(summary({}), /Нет карточек/)
  assert.match(summary({ manual_titles: ['item'] }), /Поиск по названию/)
  assert.match(summary({ stale: true }, offer), /Обновите условия/)
  assert.match(summary({ answerError: 'error' }), /Ошибка поиска/)
  assert.match(summary({}, offer), /Проверьте выбор/)
})

test('quantity changes queue the whole affected group, including chosen links', () => {
  const rows = [
    { ...parts[0], elitanQuery: 'A' },
    { ...parts[1], elitanQuery: 'B' },
    { ...parts[2], name: 'other' }
  ]
  const updated = [{ ...rows[0], quantity: 8 }, ...rows.slice(1)]
  const item = { ...offer, verified: true, status: 'in_stock', available: 20 }
  const quote = { offers: [item], recommended: url, match: 'exact' }
  const results = api.emptyStoreMap(() => ({ 1: quote, 3: quote, 4: quote }))
  const selected = api.emptyStoreMap(() => ({}))
  selected.platan[3] = item
  const next = api.invalidateQuantities(rows, updated, results, selected)
  assert.deepEqual(next.platan[1], { offers: [], stale: true })
  assert.equal(next.platan[3].stale, true)
  assert.equal(next.platan[4], quote)
  assert.equal(next.elitan[3], quote)
  assert.equal(results.platan[1], quote)
  assert.deepEqual(
    api.searchQueue(updated, ['platan', 'elitan'], next, selected),
    [
      { store: 'platan', group: updated.slice(0, 2) },
      { store: 'elitan', group: [updated[0]] }
    ]
  )
  assert.deepEqual(
    api.advisedOffers(updated.slice(0, 2), next.platan, selected.platan),
    { 3: item }
  )
})

test('retry after a failed refresh keeps the original combined quantity', async t => {
  const rows = parts.map(p => ({ ...p, quantity: 6 }))
  const results = api.emptyStoreMap(() => ({}))
  const selected = api.emptyStoreMap(() => ({}))
  results.platan[1] = results.platan[3] = { offers: [], stale: true }
  selected.platan[1] = offer
  // An independent search for the same component must stay separate.
  results.platan[4] = { offers: [], answerError: 'retry' }
  const [job] = api.searchQueue(rows, ['platan'], results, selected)
  const quantities = []
  t.mock.method(global, 'fetch', async (_, { body }) => {
    quantities.push(JSON.parse(body).quantity)
    return {
      ok: false,
      status: 502,
      json: async () => ({ code: 'invalid_answer', error: 'retry' })
    }
  })
  const run = async group => {
    const result = await api.lookup(
      { ...group[0], quantity: group.reduce((sum, p) => sum + p.quantity, 0) },
      true,
      new AbortController().signal,
      {},
      job.store
    )
    for (const p of group) results.platan[p.id] = result
  }
  await run(job.group)
  await run(api.retryGroup(rows, rows[0], results.platan))
  assert.deepEqual(quantities, [12, 12])
  assert.deepEqual(api.retryGroup(rows, rows[2], results.platan), [rows[2]])
})

test('removing a duplicate invalidates its shared warehouse and price', () => {
  const results = api.emptyStoreMap(() => ({
    1: { offers: [offer] },
    3: { offers: [offer] }
  }))
  const selected = api.emptyStoreMap(() => ({}))
  const rows = parts.slice(1)
  const next = api.invalidateQuantities(parts, rows, results, selected)
  assert.equal(next.promelec[1], undefined)
  assert.equal(next.promelec[3].stale, true)
  assert.equal(next.promelec[4], undefined)
  assert.deepEqual(api.searchQueue(rows, ['promelec'], next, selected), [
    { store: 'promelec', group: rows }
  ])
})

test('a stale selection keeps its link and only shows refreshed terms for that URL', () => {
  const chosen = {
    ...offer,
    price: 1063.51,
    delivery: '2 дня',
    status: 'in_stock',
    available: 20,
    required: 1
  }
  const render = result =>
    renderCell('platan', result, { chosen, onSearch: () => {} })
  const stale = render({ stale: true, offers: [] })
  assert.ok(stale.includes(url))
  assert.match(stale, /checked=""/)
  assert.match(stale, /Количество изменилось/)
  assert.match(stale, /Обновить/)
  assert.doesNotMatch(stale, /1063\.51|2 дня|достаточно|Карточки не найдены/)
  const refreshed = render({ offers: [{ ...offer, price: 1011.95 }] })
  assert.match(refreshed, /1011\.95 ₽/)
  assert.doesNotMatch(refreshed, /1063\.51|2 дня|достаточно/)
  const missing = render({ offers: [{ ...offer, url: url + '2', price: 999 }] })
  assert.match(missing, /не подтверждены/)
  assert.doesNotMatch(missing, /1063\.51|999 ₽/)
})

test('Platan distinguishes a lower bound from the price for this order', () => {
  const render = price_from =>
    renderCell('platan', {
      offers: [{ ...offer, price: 989.21, price_from }],
      recommended: url
    })
  assert.match(render(true), /от 989\.21 ₽/)
  assert.doesNotMatch(render(false), /от 989\.21 ₽/)
})

test('Elitan shows the assessment beside the offer outside details', () => {
  const item = {
    title: 'STM32H743ZIT6@ST',
    url: 'https://www.elitan.ru/price/item17',
    verified: false
  }
  const render = result => renderCell('elitan', { offers: [item], ...result })
  const positive = render({ suggested: item.url })
  assert.match(positive, /Подходит по мнению ИИ/)
  assert.match(positive, /наличие не проверено/)
  assert.match(render({}), /ИИ не подтвердил совпадение/)
  assert.match(
    render({ assessment_failed: true }),
    /Не удалось получить оценку ИИ/
  )
})

test('catalog failures show a warning and retry while keeping manual offers', () => {
  for (const [store, fields, warning] of [
    ['elitan', { assessment_failed: true }, /Не удалось получить оценку ИИ/],
    [
      'dko_electronshik',
      { assessment_failed: true },
      /Не удалось получить оценку ИИ/
    ],
    [
      'dko_electronshik',
      { web_search_failed: true },
      /Не удалось выполнить дополнительный веб-поиск/
    ]
  ]) {
    const result = { offers: [offer], ...fields }
    const summary = renderComponent('AiSummary', {
      expanded: false,
      entries: [{ store, result }]
    })
    assert.match(summary, /Ошибка поиска/)
    const html = renderComponent('default', {
      store,
      result,
      part: parts[0],
      onSearch: () => {}
    })
    const visible = html.replace(/<details[\s\S]*?<\/details>/g, '')
    assert.match(visible, warning)
    assert.match(visible, /Повторить/)
    assert.doesNotMatch(visible, /ИИ не подтвердил совпадение/)
    assert.match(visible, /type="checkbox"/)
    assert.equal(html.match(/Повторить/g).length, 1)
  }
})

test('Elitan distinguishes a single warehouse from the catalog total', () => {
  const item = {
    ...offer,
    verified: true,
    match: 'exact',
    status: 'in_stock',
    stock: 'На складе 20 шт.',
    available: 20,
    required: 5
  }
  const result = { offers: [item], recommended: url, match: 'exact' }
  const html = renderCell('elitan', result)
  assert.match(html, /Проверено по прайсу/)
  assert.match(html, /достаточно для 5 шт/)
  assert.match(html, /На складе 20 шт/)
  const total = { ...item, aggregate: true, stock: 'Всего по прайсу 20 шт.' }
  const aggregate = { ...result, offers: [total] }
  const manual = renderCell('elitan', aggregate)
  assert.match(manual, /уточните партию и склад/)
  assert.doesNotMatch(manual, /достаточно для/)
  assert.deepEqual(api.advisedOffers(parts, { 1: aggregate }, {}), {})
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

test('bulk suggestions are separate from exact matches and preserve manual choices', () => {
  const suggested = {
    ...offer,
    verified: false,
    status: 'unchecked',
    access_limited: true
  }
  const exact = { ...offer, verified: true, status: 'in_stock', available: 10 }
  const manual = { ...offer, url: 'manual' }
  const result = { offers: [manual, suggested], suggested: url, match: 'exact' }
  const results = {
    1: result,
    3: { offers: [exact], recommended: url, match: 'exact' },
    4: result
  }
  const selected = { 4: manual }
  const buttons = choices =>
    renderComponent('BulkSelection', {
      store: 'chipdip',
      parts,
      results,
      selected: choices
    })
  const html = buttons(selected)
  assert.match(html, /Чип и Дип/)
  assert.match(html, /Отметить точные совпадения \(1\)/)
  assert.match(html, /Отметить рекомендации ИИ \(1\)/)
  assert.deepEqual(api.advisedOffers(parts, results, selected), {
    3: exact,
    4: manual
  })
  const next = api.advisedOffers(parts, results, selected, 'suggested')
  assert.doesNotMatch(buttons(next), /Отметить рекомендации ИИ/)
  assert.deepEqual(next, { 1: suggested, 4: manual })
  assert.deepEqual(selected, { 4: manual })
  assert.deepEqual(api.advisedOffers(parts, results, next), {
    1: suggested,
    3: exact,
    4: manual
  })
  const summary = chosen =>
    renderComponent('AiSummary', {
      entries: [{ store: 'chipdip', result, chosen }]
    })
  assert.match(summary(), /Рекомендация ИИ/)
  assert.match(summary(suggested), /Проверьте выбор/)
})

test('bulk selection respects stock across exact and unchecked offers for the same URL', () => {
  const rows = parts.slice(0, 2)
  const exact = { ...offer, verified: true, status: 'in_stock', available: 3 }
  const unchecked = { ...offer, verified: false, status: 'unchecked' }
  const results = {
    1: { offers: [unchecked], suggested: url, match: 'exact' },
    3: { offers: [exact], recommended: url, match: 'exact' }
  }
  for (const [first, second] of [
    ['exact', 'suggested'],
    ['suggested', 'exact']
  ]) {
    const selected = api.advisedOffers(rows, results, {}, first)
    assert.deepEqual(
      selected,
      first === 'exact' ? { 3: exact } : { 1: unchecked }
    )
    assert.deepEqual(
      api.advisedOffers(rows, results, selected, second),
      selected
    )
  }

  // A refreshed quote supersedes the terms stored with the manual choice.
  const manual = { 3: exact }
  results[3].offers = [{ ...exact, available: 4 }]
  assert.deepEqual(api.advisedOffers(rows, results, manual, 'suggested'), {
    ...manual,
    1: unchecked
  })
  results[3].offers = [{ ...exact, available: 4, min_lot: 3, step: 2 }]
  assert.deepEqual(
    api.advisedOffers(rows, results, manual, 'suggested'),
    manual
  )
})

test('bulk suggestions carry stock limits forward within one selection', () => {
  const limited = { ...offer, aggregate: true, available: 3 }
  const results = {
    1: { offers: [limited], suggested: url },
    3: { offers: [offer], suggested: url }
  }
  assert.deepEqual(api.advisedOffers(parts, results, {}, 'suggested'), {
    1: limited
  })
})

test('bulk suggestions require explicit advice, a current result and no known shortage', () => {
  const result = { offers: [offer], suggested: url, match: 'unknown' }
  const choose = (fields, rows = parts) =>
    api.advisedOffers(rows, { 1: { ...result, ...fields } }, {}, 'suggested')
  assert.deepEqual(choose({}), { 1: offer })
  assert.deepEqual(choose({ suggested: null, recommended: url }), { 1: offer })
  assert.deepEqual(choose({}, [{ ...parts[0], quantity: 0 }]), {})
  for (const fields of [
    { suggested: null },
    { suggested: 'missing' },
    { stale: true },
    { assessment_failed: true },
    { web_search_failed: true },
    { answerError: 'invalid' },
    { offers: [{ ...offer, status: 'short' }] },
    { offers: [{ ...offer, status: 'order' }] },
    { offers: [{ ...offer, available: 4, min_lot: 5 }] }
  ])
    assert.deepEqual(choose(fields), {})
  const limited = {
    ...offer,
    aggregate: true,
    available: 4,
    min_lot: 2,
    step: 3
  }
  const results = { 1: { ...result, offers: [limited] } }
  assert.deepEqual(
    api.advisedOffers(parts, results, { 3: offer }, 'suggested'),
    { 3: offer }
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
    { status: 'unknown' },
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
