// Optional browser smoke test. All requests are intercepted, including cart writes.
// Run with playwright-core on NODE_PATH and CHROMIUM_PATH set to a Chromium binary.
const { chromium } = require('playwright-core')
const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')

const extension = path.resolve(__dirname, '../bom-cart-extension')
function chipdipRow(href, qty) {
  const id = href.split('-').at(-1)
  return `<div class="line"><div><input type="checkbox" checked><a href="${href}">Товар</a>
    <small>ном. номер: <span>${id}</span></small></div>
    <div>1 ₽ × <button>−</button><input value="${qty}"><button>+</button> = ${qty} ₽</div></div>`
}
const products = {
  chipdip: 'https://www.chipdip.ru/product/abc-123456',
  platan: 'https://www.platan.ru/cgi-bin/qwery.pl/id=2014989410',
  promelec: 'https://www.promelec.ru/product/388006/'
}
const forms = {
  chipdip:
    '<div id="ordering"><input id="qty_123456" class="ordering__value_quantity" data-itemid="123456" data-min="2" data-step="2"><button class="add2cart">Добавить в корзину</button></div>',
  platan: `<form id="form2014989410" onsubmit="return basket_add('2014989410', '1', '1141');"><input name="nom_n" value="2014989410" type="hidden"><input name="action" type="hidden" value="add"><input name="count" type="number" class="basket-count"><button class="btn-success">В корзину</button></form>`,
  promelec: `<link rel="canonical" href="${products.promelec}"><div class="js-product-price-avail"><li class="table-popup-list__item"><div class="col-table_3"><span class="table-list__counter">В наличии</span></div><div class="col-table_4"><span class="table-list__counter">1 141 шт</span></div><div class="col-table_6"><span class="table-list__counter">1 шт</span></div><input class="jsProductAmount"></li><a class="jsAddGoodsToBasket" href="#" data-archive="0">В корзину</a></div>`
}
function basket(store, product, qty) {
  const link = '<a href="' + product + '">ABC</a>'
  const input = '<input type="number" value="' + qty + '">'
  if (store === 'platan')
    return (
      '<div id="centerBlock">' +
      (qty
        ? '<table><tr><th>Количество</th></tr><tr><td>' +
          link +
          input +
          '</td></tr></table>'
        : '<h1>Моя корзина пуста</h1>') +
      '</div>'
    )
  if (store === 'promelec')
    return (
      '<div class="basket"><li class="basket-tabs__item active">Готовые к заказу (' +
      Number(!!qty) +
      ')</li><form id="basketGoods">' +
      (qty ? '<li>' + link + input + '</li>' : '') +
      '</form><p>В корзине пусто или не выбраны товары для оформления заказа.</p></div>'
    )
  return qty ? chipdipRow(product, qty) : 'Моя корзина пуста'
}

test('store pages distinguish basket rows, available stock and Platan warehouse IDs', async () => {
  const { stores, inspectCart, addProduct } = await import(
    '../bom-cart-extension/stores.mjs'
  )
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND']
  })
  try {
    const page = await browser.newPage()
    let body
    await page.route('**/*', route =>
      route.fulfill({ contentType: 'text/html; charset=utf-8', body })
    )
    const inject = (func, ...args) =>
      page.evaluate('(' + func + ')(...' + JSON.stringify(args) + ')')
    for (const key of ['platan', 'promelec']) {
      const { cart, product } = stores[key]
      const url = products[key]
      const other = url.replace(/\d+(?=\/?$)/, '999999')
      const extra =
        '<section>Смотрели<li><a href="' +
        other +
        '">ABC</a><input type="number" value="6"></li></section>'
      for (const qty of [0, 6]) {
        body = basket(key, url, qty) + extra
        await page.goto(cart)
        assert.deepEqual(
          await inject(inspectCart, cart, product.source),
          qty ? { [url]: qty } : {}
        )
      }
      body = extra
      await page.goto(cart)
      assert.equal(await inject(inspectCart, cart, product.source), null)
    }
    async function tryAdd(store, url, form, expected) {
      body =
        form +
        '<script>document.onclick = e => { e.preventDefault(); window.clicked = true }</script>'
      await page.goto(url)
      const result = await inject(addProduct, { store, url, quantity: 6 }, url)
      assert.equal(await page.evaluate(() => !!window.clicked), expected)
      if (expected) assert.equal(result.added, 6)
      else assert.equal(typeof result, 'string')
    }
    for (const term of [
      'Не в наличии',
      'Нет в наличии',
      'Будет в наличии через 7 дней',
      'В наличии через неделю'
    ])
      await tryAdd(
        'promelec',
        products.promelec,
        forms.promelec.replace('В наличии', term),
        false
      )
    const ps = products.platan.replace('id=', 'id=ps')
    const warehouse = forms.platan.replace(
      '<input ',
      '<input name="ps" type="hidden" value="ps"><input '
    )
    await tryAdd('platan', ps, warehouse, true)
    await tryAdd('platan', ps, forms.platan, false)
    await tryAdd('platan', products.platan, warehouse, false)
    await tryAdd(
      'platan',
      ps,
      warehouse.replace("basket_add('2014989410'", "basket_add('999999'"),
      false
    )
  } finally {
    await browser.close()
  }
})

test('extension fills simulated baskets, handles bulk selection and recovers lost responses', async () => {
  const context = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM_PATH,
    headless: true,
    channel: 'chromium',
    args: [
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension
    ]
  })
  try {
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent('serviceworker', { timeout: 10000 }))
    const { stores } = await import('../bom-cart-extension/stores.mjs')
    // The mock parser uses a host already granted by the manifest so the test
    // does not require simulating a click in the browser toolbar.
    const parser = 'https://www.platan.ru/test-parser'
    const lines = Object.entries(products).map(([store, url]) => ({
      store,
      url,
      title: 'ABC',
      quantity: 6,
      requested: 6,
      min: 1,
      step: 1,
      price: 10,
      problem: ''
    }))
    const clicks = []
    let confirmAdd = true
    let actual = 6
    const cart = new Set()
    const batch = new Map()
    const quantities = new Map()
    let extras = ''
    let cartFailures = 0
    await context.route('**/*', route => {
      const url = route.request().url()
      if (url.startsWith('chrome-extension://')) return route.continue()
      const html = body =>
        route.fulfill({ contentType: 'text/html; charset=utf-8', body })
      if (url === parser)
        return html(
          '<main id="app"><div data-bom-cart-v1=\'' +
            JSON.stringify(lines) +
            "'></div></main>"
        )
      if (url === stores.chipdip.cart && cartFailures > 0) {
        cartFailures--
        return html('Сервис временно недоступен')
      }
      if (batch.size && url === stores.chipdip.cart)
        return html(
          ([...quantities]
            .map(([href, qty]) => chipdipRow(href, qty))
            .join('') || 'Моя корзина пуста') +
            '<div>Всего ' +
            quantities.size +
            ' товаров</div>' +
            extras
        )
      if (url.endsWith('/abc-100005') || url.endsWith('/abc-8005279252'))
        return html(
          "<script>history.replaceState(null,'','/product/abc-999999')</script>"
        )
      if (batch.has(url)) {
        const id = url.split('-').at(-1)
        return html(
          (id === '100004'
            ? "<script>history.replaceState(null,'','/product0/new-100004')</script>"
            : '') +
            forms.chipdip
              .replaceAll('123456', id)
              .replace('data-min="2"', 'data-min="10"') +
            `<script>document.querySelector('button').onclick=()=>fetch('/batch?sku=${id}&qty='+document.querySelector('input').value)</script>`
        )
      }
      if (url.startsWith('https://www.chipdip.ru/batch?')) {
        const params = new URL(url).searchParams
        const href = 'https://www.chipdip.ru/product/abc-' + params.get('sku')
        assert.ok(!quantities.has(href))
        quantities.set(href, Number(params.get('qty')))
        if (params.get('sku') === '100004') cartFailures = 1
        return html('ok')
      }
      for (const [key, product] of Object.entries(products)) {
        if (url === stores[key].cart)
          return html(basket(key, product, cart.has(key) ? actual : 0))
        if (url === product)
          return html(
            forms[key] +
              `<script>
          document.querySelector('button,a').onclick=e=>{
            e.preventDefault()
            fetch('/mock-added?qty='+document.querySelector('input:not([type=hidden])').value)
          }
        </script>`
          )
        if (url.startsWith(new URL(product).origin + '/mock-added?')) {
          clicks.push([key, new URL(url).searchParams.get('qty')])
          if (confirmAdd) cart.add(key)
          return html('ok')
        }
      }
      return route.abort()
    })
    const source = context.pages()[0]
    await source.goto(parser)
    const id = await worker.evaluate(
      async () => (await chrome.tabs.query({ active: true }))[0].id
    )
    const panel = await context.newPage()
    // Let Playwright attach its route handler before the first navigation
    // of tabs created by the extension.
    await panel.addInitScript(() => {
      if (location.protocol !== 'chrome-extension:') return
      const create = chrome.tabs.create.bind(chrome.tabs)
      const execute = chrome.scripting.executeScript.bind(chrome.scripting)
      chrome.scripting.executeScript = async opts => {
        const result = await execute(opts)
        if (opts.args[0]?.url?.endsWith('100004') && result[0].result?.added)
          throw Error('Frame removed after click')
        return result
      }
      chrome.tabs.create = async ({ url, ...opts }) => {
        const tab = await create({ ...opts, url: 'about:blank' })
        await new Promise(r => setTimeout(r, 300))
        return chrome.tabs.update(tab.id, { url })
      }
    })
    panel.setDefaultTimeout(45000)
    panel.on('dialog', d => d.accept())
    await panel.goto(new URL('cart.html#' + id, worker.url()).href)
    const sections = panel.locator('section')
    const run = async (index, message) => {
      const section = sections.nth(index)
      await section.getByRole('button', { name: /Добавить в корзину/ }).click()
      try {
        await section
          .getByText(new RegExp(message + '|Остановлено'))
          .first()
          .waitFor()
        await section
          .getByText('Остановить после позиции')
          .waitFor({ state: 'hidden' })
        assert.match(await section.innerText(), new RegExp(message))
      } catch (error) {
        console.log(await panel.locator('body').innerText())
        throw error
      }
    }
    for (let i = 0; i < 3; i++) await run(i, 'Проверено 1 из 1')
    assert.deepEqual(
      clicks,
      Object.keys(products).map(key => [key, '6'])
    )
    await panel.reload()
    await run(0, 'уже в корзине 1')
    assert.equal(clicks.length, 3)
    cart.clear()
    confirmAdd = false
    await run(1, 'Нет подтверждения')
    assert.equal(clicks.length, 4)
    const missing = sections.nth(1)
    assert.equal(await missing.getByText('Отметить все').isDisabled(), true)
    assert.match(await missing.innerText(), /требуют проверки 1, в очереди 0/)
    confirmAdd = true
    actual = 12
    await run(2, 'В корзине 12 шт. вместо 6')
    assert.equal(clicks.length, 5)
    await panel.reload()
    await source.locator('[data-bom-cart-v1]').evaluate(el => el.remove())
    await run(2, 'Проверьте вкладку парсера')
    assert.equal(clicks.length, 5)

    // The search knew no minimum. On the live card the minimum is ten,
    // with an increment of two. The middle line must not block the last.
    for (const [index, qty] of [4, 11, 12].entries()) {
      const url = 'https://www.chipdip.ru/product/abc-' + (100001 + index)
      batch.set(url, { ...lines[0], url, quantity: qty, requested: qty })
    }
    lines.splice(0, lines.length, ...batch.values())
    await source.reload()
    await panel.reload()
    await run(0, 'Проверено 3 из 3')
    assert.deepEqual([...quantities.values()], [10, 12])
    const section = sections.first()
    assert.match(
      await section.innerText(),
      /Добавлено 2, уже в корзине 0, пропущено 1/
    )
    assert.match(await section.innerText(), /минимальная партия вместо 4 шт/)
    assert.match(await section.innerText(), /Отметьте для добавления 12 шт/)
    const middle = section.locator('input').nth(1)
    assert.equal(await middle.isChecked(), false)
    await middle.check()
    await run(0, 'Проверено 1 из 1')
    assert.deepEqual([...quantities.values()], [10, 12, 12])

    // Three prior additions. A lost response, unreadable cart and changed
    // URL on the fourth must not cause a repeat click or lose later rows.
    for (let i = 4; i <= 8; i++) {
      const url = 'https://www.chipdip.ru/product/abc-10000' + i
      batch.set(url, {
        ...lines[0],
        url,
        quantity: 12,
        requested: 12,
        review: true
      })
    }
    lines.splice(0, lines.length, ...batch.values())
    await source.reload()
    await panel.reload()
    const mark = section.getByText('Отметить все')
    const clear = section.getByText('Снять все')
    await clear.click()
    assert.equal(await section.locator('input:checked').count(), 0)
    await mark.click()
    assert.equal(await section.locator('input:checked').count(), 8)
    await run(0, 'Проверено 8 из 8')
    assert.match(
      await section.innerText(),
      /Добавлено 4, уже в корзине 1, пропущено 1, требуют проверки 2, в очереди 0/
    )
    assert.equal(quantities.size, 7)
    assert.ok(!quantities.has(lines[4].url))
    await mark.click()
    assert.equal(await section.locator('input:checked').count(), 1)
    assert.equal(await section.locator('input').nth(4).isChecked(), true)

    // Five actual lines, four recommendation links and one absent item.
    batch.clear()
    quantities.clear()
    const ids = [
      '9000436194',
      '9001567691',
      '9000585302',
      '9000480540',
      '9000103886',
      '373033076',
      '6038',
      '9000161965',
      '8073290705',
      '8005279252'
    ]
    ids.forEach((id, i) => {
      const url = 'https://www.chipdip.ru/product/abc-' + id
      const qty = i === 4 ? 4 : 1
      batch.set(url, {
        ...lines[0],
        url,
        quantity: qty,
        requested: qty,
        review: true
      })
      if (i < 5) quantities.set(url, qty)
      else if (i < 9)
        extras += `<li><a href="${url}">Смотрели</a><input type="number" value="1"></li>`
    })
    lines.splice(0, lines.length, ...batch.values())
    lines[5].alternative = true
    await source.reload()
    await panel.reload()
    await section.getByText('Сверить с корзиной').click()
    await section.getByText(/Совпало по количеству 5 из 10/).waitFor()
    assert.equal(
      await section
        .locator('tbody tr')
        .filter({ hasText: 'Нет в корзине' })
        .count(),
      5
    )
    await mark.click()
    assert.equal(await section.locator('input:checked').count(), 5)
    const alternative = await section.locator('tbody tr').nth(5).innerText()
    assert.match(alternative, /Проверьте выбор/)
    assert.match(alternative, /Выбрано в нескольких магазинах/)
    assert.match(alternative, /Нет в корзине/)
    assert.equal(quantities.size, 5)
    await run(0, 'Проверено 5 из 5')
    assert.equal(quantities.size, 9)
    assert.equal(quantities.get(lines[4].url), 4)
    assert.equal(quantities.has(lines[9].url), false)
    assert.match(
      await section.innerText(),
      /Добавлено 4, уже в корзине 0, пропущено 1/
    )
    assert.match(await section.locator('ul').innerText(), /перенаправил/)
    // A partial read must not let the parser infer that products are absent.
    extras = chipdipRow('https://www.chipdip.ru/product/abc-999997', 1)
    await section.getByText('Сверить с корзиной').click()
    await section.getByText(/Сверка не выполнена/).waitFor()
    assert.equal(quantities.size, 9)
  } finally {
    await context.close()
  }
})
