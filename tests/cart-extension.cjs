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
  promelec: 'https://www.promelec.ru/product/388006/',
  elitan: 'https://www.elitan.ru/price/item410022',
  dko_electronshik: 'https://www.electronshik.ru/item/UNIROYAL/0603WAF4701T5E'
}
function dkoCartRow(id, href, pnid, qty) {
  return `<tbody id="item_line-${id}"><tr class="item-${id}">
    <td><input type="checkbox" class="cart_item_cbx" id="cart_item-${id}"
      data-pnid="${pnid}" data-qty="${qty}"></td>
    <td><a href="${href}">${pnid}</a></td><td>${qty} шт</td>
    <td class="cart-lines-item-stocks buy_block_at_cart"></td>
  </tr></tbody>`
}

function dkoTable(rows, cart) {
  return `<script>window.Cart = ${JSON.stringify(cart)};</script>
    <div id="cart_content"><h1>Корзина</h1><table>${rows}
    <tfoot class="cart-lines-footer"></tfoot></table></div>`
}

const deletedDko = `<h2>Удаленные товары</h2><table class="cart-lines">
  <tbody id="item_line-87" class="cart-lines-item"><tr>
    <td><a href="/item/RUICHI/HC49S-8.000%20MHZ-20pF">RUICHI</a></td>
    <td><input type="button" value="Выбрать предложения" data-deleted="1"></td>
  </tr></tbody></table>`

const emptyDko = `<script>window.Cart = [];</script>
  <div id="cart_content"><h1>Корзина пуста</h1><div id="items_at_cart"></div>
  ${deletedDko}</div>`

function elitanRow(id, stock) {
  return (
    '<tr class="itemtr"><td class="listProductPrice"><table><tr class="normal_grad"><td>от <a href="#">2</a></td></tr></table></td>' +
    '<td class="listProductStock"><span class="spc1">' +
    stock +
    '</span></td>' +
    '<td><form class="addbasketform"><span class="tbpack">кратно <span>2</span></span>' +
    '<input type="number" class="countitem" name="kolich" id="' +
    id +
    '">' +
    '<button id="add_basket_button">🛒 Добавить<br>в Корзину<br>(со склада)</button>' +
    '<input type="hidden" name="id" value="' +
    id +
    '"><input type="hidden" name="new_extra" value="0">' +
    '<input type="hidden" name="typebasket" value=""></form></td></tr>'
  )
}
function dkoRow(i) {
  return (
    '<tr id="dms-offer-' +
    i +
    '" class="dms_offer">' +
    '<td class="offer-header-avail" data-qty="100">100 шт</td>' +
    '<td class="offer-header-buy"><input class="offer_qty_dms" id="dms-' +
    i +
    '-qty" value="0" onkeyup="this.nextElementSibling.value=this.value">' +
    '<input type="hidden" class="dms_qty_input" id="dms-offer-qty-' +
    i +
    '" value="0" data-qty_in_cart="0"></td></tr>'
  )
}
const dkoOffer = {
  min: 2,
  step: 2,
  max: 100,
  prices: [{ min_qty: 2, max_qty: 100, price: '9.50' }]
}
const forms = {
  elitan:
    '<div class="bignote_price"><span itemprop="sku">410022</span></div>' +
    '<div id="search_bignote"><table class="grads_410022">' +
    elitanRow('abc', 100) +
    '</table></div>',
  dko_electronshik:
    '<link itemprop="url" href="' +
    products.dko_electronshik +
    '">' +
    '<table id="item_offers" data-deleted="0" data-action="view" data-curr_code="RUR"><tbody id="offers">' +
    '<tr hidden><td><p id="dms-json">' +
    JSON.stringify([dkoOffer, dkoOffer]) +
    '</p></td></tr>' +
    dkoRow(0) +
    '</tbody></table><input type="button" id="add_to_cart" value="Купить">',
  chipdip:
    '<div id="ordering"><input id="qty_123456" class="ordering__value_quantity" data-itemid="123456" data-min="2" data-step="2"><button class="add2cart">Добавить в корзину</button></div>',
  platan: `<form id="form2014989410" onsubmit="return basket_add('2014989410', '1', '1141');"><input name="nom_n" value="2014989410" type="hidden"><input name="action" type="hidden" value="add"><input name="count" type="number" class="basket-count"><button class="btn-success">В корзину</button></form>`,
  promelec: `<link rel="canonical" href="${products.promelec}"><div class="js-product-price-avail"><li class="table-popup-list__item"><div class="col-table_3"><span class="table-list__counter">В наличии</span></div><div class="col-table_4"><span class="table-list__counter">1 141 шт</span></div><div class="col-table_6"><span class="table-list__counter">1 шт</span></div><input class="jsProductAmount"></li><a class="jsAddGoodsToBasket" href="#" data-archive="0">В корзину</a></div>`
}
function basket(store, product, qty) {
  const link = '<a href="' + product + '">ABC</a>'
  const input = '<input type="number" value="' + qty + '">'
  if (store === 'elitan')
    return (
      '<div class="main_block_content">' +
      (qty
        ? '<div class="basket_div"><table><tr class="basket_tr"><td>' +
          link +
          '<input type="hidden" name="count" value="0"><form class="update_item_basket2">' +
          input.replace('<input', '<input name="count"') +
          '</form></td></tr></table></div>'
        : '<h1>Моя корзина:</h1><b>Корзина пуста</b>') +
      '</div>'
    )
  if (store === 'dko_electronshik')
    return qty
      ? '<div id="cart_content"><div class="cart-lines-item">' +
          link +
          '<input type="checkbox" class="cart_item_cbx" data-qty="' +
          qty +
          '"></div></div>'
      : '<h1>Корзина пуста</h1><div id="items_at_cart"></div>'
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

test('store pages distinguish basket rows, available stock and Platan warehouse IDs', async t => {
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
    for (const key of ['platan', 'promelec', 'elitan', 'dko_electronshik']) {
      const { cart, product } = stores[key]
      const url = products[key]
      const other = url.replace(/\d+\w*(?=\/?$)/, '999999')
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
      if (key === 'elitan' || key === 'dko_electronshik') {
        body = basket(key, url, 6).replace(
          '</a>',
          '</a><a href="' + other + '">Другой</a>'
        )
        await page.goto(cart)
        assert.equal(await inject(inspectCart, cart, product.source), null)
      }
    }
    const readBasket = async (key, html) => {
      const { cart, product } = stores[key]
      body = html
      await page.goto(cart)
      return inject(inspectCart, cart, product.source)
    }
    const elCart = basket('elitan', products.elitan, 6)
    assert.equal(
      await readBasket(
        'elitan',
        elCart.replace(
          '<table>',
          '<select id="current_basket_select"><option>Проект (2)</option></select><table>'
        )
      ),
      null
    )
    const dkoCart = basket('dko_electronshik', products.dko_electronshik, 6)
    await t.test(
      'Electronshik ignores deleted products but rejects incomplete carts',
      async () => {
        const read = html => readBasket('dko_electronshik', html)
        assert.deepEqual(await read(emptyDko), {})
        assert.equal(await read(emptyDko.replace('[]', '{"other":{}}')), null)
        assert.equal(
          await read(emptyDko.replace('Корзина пуста', 'Корзина')),
          null
        )
        assert.equal(await read(emptyDko.replace('data-deleted="1"', '')), null)
        const url = products.dko_electronshik
        const active = dkoTable(dkoCartRow(1, url, 'ABC', 6), {
          ABC: { prices: { '9.50': 6 } }
        }).replace('</div>', deletedDko + '</div>')
        assert.deepEqual(await read(active), { [url]: 6 })
        assert.equal(await read(active.replace('item_line-1', 'unknown')), null)
      }
    )
    await t.test(
      'Electronshik reads every product group in the cart table',
      async () => {
        const first = '/item/YIC/8.00M-HC49-S'
        const second = '/item/ESPRES/ESP32-WROOM-32%20%5B4MB%5D'
        const a = '8.00M-HC49-S (YIC)'
        const b = 'ESP32-WROOM-32 [4MB] (ESPRES)'
        const rows = dkoCartRow(1, first, a, 1) + dkoCartRow(2, second, b, 6)
        const cart = {
          [a]: { prices: { 6.83: 1 } },
          [b]: { prices: { '372.10': 6 } }
        }
        const read = html =>
          readBasket('dko_electronshik', dkoTable(html, cart))
        assert.deepEqual(await read(rows), {
          ['https://www.electronshik.ru' + first]: 1,
          ['https://www.electronshik.ru' + second]: 6
        })
        assert.equal(await read(rows.replace('item_line-2', 'unknown')), null)
        assert.equal(await read(rows.replace(second, '/search')), null)
      }
    )
    const prices =
      '<script>window.Cart = {"ABC":{"prices":{"9":4,"8":2}}};</script>'
    await t.test(
      'Electronshik checks multiline cart totals against the row',
      async () => {
        const multiline = prices.replace('{"ABC"', '{\n  "ABC"')
        for (const qty of [6, 4]) {
          const row = dkoCart.replace(
            'data-qty="6"',
            `data-pnid="ABC" data-qty="${qty}"`
          )
          assert.deepEqual(
            await readBasket('dko_electronshik', row + multiline),
            {
              [products.dko_electronshik]: qty === 6 ? 6 : null
            }
          )
        }
      }
    )
    await t.test(
      'Electronshik needs matching price data when Cart is present',
      async () => {
        for (const html of [
          dkoCart + prices,
          dkoCart.replace('data-qty', 'data-pnid="XYZ" data-qty') + prices,
          dkoCart.replace('data-qty', 'data-pnid="ABC" data-qty') +
            prices.replace('"prices"', '"other"')
        ])
          assert.deepEqual(await readBasket('dko_electronshik', html), {
            [products.dko_electronshik]: null
          })
        assert.equal(
          await readBasket(
            'dko_electronshik',
            dkoCart + '<script>window.Cart = null;</script>'
          ),
          null
        )
      }
    )
    assert.deepEqual(
      await readBasket(
        'dko_electronshik',
        dkoCart.replace('data-qty="6"', 'data-pnid="ABC"') + prices
      ),
      { [products.dko_electronshik]: 6 }
    )
    assert.deepEqual(
      await readBasket(
        'dko_electronshik',
        dkoCart.replace('data-qty="6"', 'data-pnid="ABC" data-qty="4"') + prices
      ),
      { [products.dko_electronshik]: null }
    )
    async function tryAdd(store, url, form, expected, extra = {}) {
      body =
        form +
        '<script>document.onclick = e => { e.preventDefault(); window.clicked = true }</script>'
      await page.goto(url)
      const result = await inject(
        addProduct,
        { store, url, quantity: 6, ...extra },
        url
      )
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
    for (const form of [
      forms.elitan.replace('>410022<', '>410023<'),
      forms.elitan.replace('value=""', 'value="blitz"'),
      forms.elitan.replace('add_basket_button', 'add_extra_basket_button'),
      forms.elitan.replace(
        '</table></div>',
        elitanRow('def', 20) + '</table></div>'
      ),
      forms.elitan.replace('>100<', '>5<')
    ])
      await tryAdd('elitan', products.elitan, form, false)
    const dko = forms.dko_electronshik
    await t.test(
      'Electronshik asks before increasing 9 pieces to a reel of 16000',
      async () => {
        const url = products.dko_electronshik
        const reel = {
          min: 16000,
          max: 140000,
          step: 4000,
          prices: [{ min_qty: 16000, max_qty: 140000, price: '0.09' }]
        }
        body =
          dko
            .replace(JSON.stringify(dkoOffer), JSON.stringify(reel))
            .replace('data-qty="100"', 'data-qty="140000"') +
          '<script>document.onclick=()=>window.clicked=true</script>'
        await page.goto(url)
        const add = quantity =>
          inject(addProduct, { store: 'dko_electronshik', url, quantity }, url)
        assert.deepEqual(await add(9), {
          suggested: 16000,
          minimum: 16000,
          step: 4000
        })
        assert.equal(await page.evaluate(() => !!window.clicked), false)
        assert.equal((await add(16000)).added, 16000)
        assert.equal(await page.evaluate(() => !!window.clicked), true)
      }
    )
    await t.test(
      'Electronshik ignores escape case but preserves the part number',
      async () => {
        const url = products.dko_electronshik.replace('UNIROYAL', '%d0%a2')
        const card = dko.replace('UNIROYAL', '%D0%A2')
        await tryAdd('dko_electronshik', url, card, true)
        await tryAdd('dko_electronshik', url, card.replace('WAF', 'waf'), false)
      }
    )
    await t.test(
      'Electronshik blocks hidden quantities before and after input',
      async () => {
        // Only the first warehouse has enough stock for the requested quantity.
        const other = dkoRow(1).replace('data-qty="100"', 'data-qty="2"')
        const two = dko.replace('</tbody>', other + '</tbody>')
        const hidden = 'id="dms-offer-qty-1"'
        for (const form of [
          two.replace(hidden + ' value="0"', hidden + ' value="8"'),
          two +
            '<script>document.oninput = () => document.getElementById("dms-offer-qty-1").value = "8"</script>'
        ]) {
          await tryAdd(
            'dko_electronshik',
            products.dko_electronshik,
            form,
            false
          )
          assert.equal(await page.locator('#dms-offer-qty-1').inputValue(), '8')
        }
      }
    )
    await tryAdd('dko_electronshik', products.dko_electronshik, dko, false, {
      price: 9
    })
    const immediate = dkoRow(1).replace(
      '</tr>',
      '<td class="offer-header-dt"><span class="part_special_mark_inst">Немедленно</span></td></tr>'
    )
    await tryAdd(
      'dko_electronshik',
      products.dko_electronshik,
      dko
        .replace('</tbody>', immediate + '</tbody>')
        .replace('id="add_to_cart"', 'id="add_to_cart" disabled') +
        '<script>setTimeout(() => document.querySelector("#add_to_cart").disabled = false, 250)</script>',
      true
    )
    assert.equal(await page.locator('#dms-0-qty').inputValue(), '0')
    assert.equal(await page.locator('#dms-1-qty').inputValue(), '6')
    const withTwo = forms.elitan.replace(
      '</table></div>',
      elitanRow('def', 20) + '</table></div>'
    )
    await tryAdd('elitan', products.elitan, withTwo, true, { available: 20 })
    assert.equal(await page.locator('#def').inputValue(), '6')
    assert.equal(await page.locator('#abc').inputValue(), '')
    const lotId = '1'.repeat(32)
    const sameStock = withTwo.replace('>20<', '>100<').replaceAll('def', lotId)
    await tryAdd('elitan', products.elitan, sameStock, true, {
      available: 100,
      lotId
    })
    assert.equal(await page.locator('[id="' + lotId + '"]').inputValue(), '6')
    await tryAdd('elitan', products.elitan, sameStock, false, {
      available: 100,
      lotId: '2'.repeat(32)
    })
    const ranked = withTwo
      .replace(
        'id="abc">',
        'id="abc"><input type="hidden" name="term_delay" value="7">'
      )
      .replace(
        'id="def">',
        'id="def"><input type="hidden" name="term_delay" value="2">'
      )
    await tryAdd('elitan', products.elitan, ranked, true, { available: 150 })
    assert.equal(await page.locator('#def').inputValue(), '6')
    await tryAdd(
      'elitan',
      products.elitan,
      forms.elitan.replace(
        '<table class="grads_410022">',
        '<a class="show_grad" id="link_grad_410022" onclick="this.nextElementSibling.hidden=false">Показать партии</a><table hidden class="grads_410022">'
      ),
      true
    )
    for (const form of [
      dko.replace('data-qty_in_cart="0"', 'data-qty_in_cart="4"'),
      dko.replace('onkeyup=', 'data-ignore='),
      dko.replace('data-qty="100"', 'data-qty="4"'),
      dko.replace('0603WAF', '0604WAF'),
      dko.replace('</tbody>', dkoRow(1) + '</tbody>'),
      dko.replace(
        '</tbody>',
        dkoRow(1).replace('value="0"', 'value="8"') + '</tbody>'
      )
    ])
      await tryAdd('dko_electronshik', products.dko_electronshik, form, false)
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
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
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
        if (key === 'dko_electronshik' && url === stores[key].cart) {
          if (!cart.has(key)) return html(emptyDko)
          return html(
            dkoTable(dkoCartRow(1, product, 'ABC', actual), {
              ABC: { prices: { '9.50': actual } }
            }).replace('</div>', deletedDko + '</div>')
          )
        }
        if (url === stores[key].cart)
          return html(basket(key, product, cart.has(key) ? actual : 0))
        if (url === products.elitan)
          return html(
            forms.elitan +
              `<script>
            // Live stock refresh replaces the form before its first submit.
            document.addEventListener('input', e=>{
              const table = e.target.closest('table.grads_410022')
              table.innerHTML = table.innerHTML
            },{once:true})
            document.onsubmit=e=>{
              e.preventDefault()
              window.attempts=(window.attempts||0)+1
              const qty = e.target.querySelector('[name=kolich]').value
              document.body.insertAdjacentHTML('beforeend','<div class="PopupMessageBig"><button class="warning_product">Понятно</button></div>')
              document.querySelector('.warning_product').onclick=async()=>{
                document.querySelector('.PopupMessageBig').remove()
                await fetch('/mock-added?qty='+qty)
                document.body.insertAdjacentHTML('beforeend','<div class="PopupMessage"><div class="PopupMsg">Товар добавлен в корзину.</div></div>')
              }
            }
          </script>`
          )
        if (url === product)
          return html(
            forms[key] +
              `<script>
          document.querySelector('#add_basket_button, #add_to_cart, button.add2cart, button.btn-success, a.jsAddGoodsToBasket').onclick=e=>{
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
    await panel.exposeFunction('waitForBlank', async () => {
      const blank = page => page.url() === 'about:blank'
      const tab =
        context.pages().find(blank) ||
        (await context.waitForEvent('page', {
          predicate: blank,
          timeout: 15000
        }))
      await tab.waitForLoadState()
    })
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
        await window.waitForBlank()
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
          // A batch opens and verifies several tabs for every selected item.
          .waitFor({ timeout: 120000 })
        await section
          .getByText('Остановить после позиции')
          .waitFor({ state: 'hidden' })
        assert.match(await section.innerText(), new RegExp(message))
      } catch (error) {
        console.log(await panel.locator('body').innerText())
        throw error
      }
    }
    const count = Object.keys(products).length
    await sections.first().waitFor()
    assert.equal(await sections.count(), count)
    for (let i = 0; i < count; i++) {
      if (i !== 3) {
        await run(i, 'Добавлено 1')
        continue
      }
      const opened = context.waitForEvent('page', {
        predicate: async page => {
          await page.waitForURL(/elitan\.ru\//)
          return page.url() === products.elitan
        }
      })
      const filling = run(i, 'Добавлено 1')
      const item = await opened
      await sections
        .nth(i)
        .getByText(/Ответьте на запрос Элитана/)
        .waitFor()
      await item.waitForFunction(() => document.visibilityState === 'visible')
      await item.waitForTimeout(2200)
      assert.equal(cart.has('elitan'), false)
      assert.equal(await item.evaluate(() => window.attempts), 1)
      await item.getByText('Понятно').click()
      await filling
    }
    assert.deepEqual(
      clicks,
      Object.keys(products).map(key => [key, '6'])
    )
    await panel.reload()
    await run(0, 'уже в корзине 1')
    await run(3, 'уже в корзине 1')
    await run(4, 'уже в корзине 1')
    assert.equal(clicks.length, count)
    cart.clear()
    confirmAdd = false
    await run(1, 'Нет подтверждения')
    assert.equal(clicks.length, count + 1)
    const missing = sections.nth(1)
    assert.equal(await missing.getByText('Отметить все').isDisabled(), true)
    assert.match(await missing.innerText(), /требуют проверки 1, в очереди 0/)
    confirmAdd = true
    actual = 12
    await run(2, 'В корзине 12 шт. вместо 6')
    assert.equal(clicks.length, count + 2)
    await panel.reload()
    await source.locator('[data-bom-cart-v1]').evaluate(el => el.remove())
    await run(2, 'Проверьте вкладку парсера')
    assert.equal(clicks.length, count + 2)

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
