export const stores = {
  chipdip: {
    name: 'Чип и Дип',
    cart: 'https://www.chipdip.ru/cart',
    product: /^https:\/\/www\.chipdip\.ru\/product0?\/[\w+-][\w+.-]*$/
  },
  platan: {
    name: 'Платан',
    cart: 'https://www.platan.ru/cgi-bin/shop_basket.pl',
    product:
      /^https:\/\/www\.platan\.ru\/cgi-bin\/qwery\.pl\/id=(?:ps)?[1-9]\d*$/
  },
  promelec: {
    name: 'Промэлектроника',
    cart: 'https://www.promelec.ru/basket/',
    product: /^https:\/\/www\.promelec\.ru\/product\/[1-9]\d*\/$/
  },
  elitan: {
    name: 'Элитан',
    product: /^https:\/\/www\.elitan\.ru\/price\/item[1-9]\d*$/
  },
  dko_electronshik: {
    name: 'Электронщик',
    product: /^https:\/\/www\.electronshik\.ru\/item\/[^/?#\\\s]+\/[^/?#\\\s]+$/
  }
}

export function parseLines(raw) {
  const lines = JSON.parse(raw)
  if (!Array.isArray(lines) || !lines.length || lines.length > 5000)
    throw Error()
  const seen = new Set()
  for (const line of lines) {
    const {
      store,
      url,
      title,
      requested,
      quantity,
      min,
      step,
      problem,
      price
    } = line
    if (
      typeof store !== 'string' ||
      !Object.hasOwn(stores, store) ||
      typeof url !== 'string' ||
      url.length > 1000 ||
      !stores[store].product.test(url) ||
      (store !== 'dko_electronshik' && new URL(url).href !== url) ||
      /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(url) ||
      typeof title !== 'string' ||
      typeof problem !== 'string' ||
      (price !== null && (!Number.isFinite(price) || price < 0))
    )
      throw Error()
    const key = productKey(url)
    if (seen.has(key)) throw Error()
    seen.add(key)
    if (
      !problem &&
      (![requested, quantity, min, step].every(
        n => Number.isSafeInteger(n) && n >= 1 && n <= 100000
      ) ||
        quantity !==
          min + Math.max(0, Math.ceil((requested - min) / step)) * step)
    )
      throw Error()
  }
  return lines
}

// Chipdip can change the slug or switch between /product and /product0.
// When following a redirect we also require the form's item ID to match.
export function productKey(url) {
  const clean = url.split(/[?#]/)[0].replace(/\/$/, '')
  if (!stores.chipdip.product.test(clean)) return url
  const id = clean.match(/-(\d{6,})$/)?.[1]
  return id ? 'chipdip:' + id : clean
}

// Injected functions run in an isolated world on the validated page.
export function inspectCart(url, pattern) {
  if (
    (location.origin + location.pathname).replace(/\/$/, '') !==
    url.replace(/\/$/, '')
  )
    return null
  const product = new RegExp(pattern)
  const items = {}
  const text = document.body.innerText.replace(/\s+/g, ' ')
  const empty =
    /корзин[ае]\s+(?:(?:пока|ещё|еще|сейчас)\s+)?(?:пуст[ао]|нет товаров)/i.test(
      text
    )
  if (location.hostname === 'www.chipdip.ru') {
    // A product link can be a recommendation, even on /cart. Start at
    // the controls and find the smallest row with one printed catalogue ID.
    const labels =
      /(?:ном\.?\s*номер|номенклатурный\s+номер)\s*[:№]?\s*(\d{3,18})/gi
    const rows = new Map()
    const controls =
      'input[type=checkbox], [role=checkbox], input[type=number], input[type=text], input[type=tel], input:not([type]), [role=spinbutton], [contenteditable=true]'
    const valueOf = field => {
      const value = (
        field.value ??
        field.getAttribute('aria-valuenow') ??
        field.textContent
      ).replace(/\s/g, '')
      return /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null
    }
    for (const control of document.querySelectorAll(controls)) {
      if (
        control.closest('header,footer,nav,aside,[hidden],[aria-hidden=true]')
      )
        continue
      const check = control.matches('input[type=checkbox], [role=checkbox]')
      if (!check && (!control.offsetWidth || !valueOf(control))) continue
      for (
        let row = control.parentElement;
        row && row !== document.body;
        row = row.parentElement
      ) {
        if (!row.getClientRects().length) break
        const content = row.innerText
        const ids = [...content.matchAll(labels)]
        if (!ids.length) continue
        if (ids.length !== 1) break
        const fields = [...row.querySelectorAll(controls)]
        const hasCheck = fields.some(el =>
          el.matches('input[type=checkbox], [role=checkbox]')
        )
        // A quantity selector by itself also appears on catalogue cards.
        if (!hasCheck && !/=\s*[\d\s,.]+\s*₽/.test(content)) continue
        const quantities = fields.filter(
          el =>
            el.offsetWidth &&
            !el.matches('input[type=checkbox], [role=checkbox]') &&
            valueOf(el)
        )
        const id = ids[0][1]
        const qty = quantities.length === 1 ? valueOf(quantities[0]) : null
        if (!rows.has(id) || qty != null) rows.set(id, qty)
        items['chipdip:' + id] = rows.get(id)
        // Older short links need not end in the printed catalogue number.
        for (const link of row.querySelectorAll('a[href]')) {
          const href = link.href.split(/[?#]/)[0].replace(/\/$/, '')
          if (product.test(href) && !/-(\d{6,})$/.test(href))
            items[href] = rows.get(id)
        }
        if (qty != null) break
      }
    }
    const total = text.match(/всего\s+(\d+)\s+товар/i)
    if (total && Number(total[1]) !== rows.size)
      return {
        error:
          'На сайте позиций — ' +
          total[1] +
          ', распознано — ' +
          rows.size +
          '. Проверьте активную корзину.'
      }
    return rows.size || empty || total ? items : null
  }
  // A recommendation can contain both a product link and a quantity input.
  // Only inspect the active basket, never the rest of the page.
  const promelec = location.hostname === 'www.promelec.ru'
  const root = document.querySelector(
    promelec ? 'form#basketGoods' : '#centerBlock'
  )
  if (!root) return null
  // Promelec also displays "В корзине пусто или не выбраны товары" when
  // nothing is checked. Only the active tab count establishes an empty cart.
  const active = root
    .closest('.basket')
    ?.querySelector('.basket-tabs__item.active')
  const isEmpty = promelec
    ? /готовые к заказу\s*\(0\)/i.test(active?.textContent || '')
    : /корзина\s+пуста/i.test(root.querySelector('h1')?.innerText || '')
  const hrefOf = a => {
    const path = a.href.split(/[?#]/)[0].replace(/\/$/, '')
    return promelec ? path + '/' : path
  }
  for (const a of root.querySelectorAll('a[href]')) {
    const href = hrefOf(a)
    if (
      !product.test(href) ||
      a.closest('aside, nav, footer, header, [hidden], [aria-hidden=true]')
    )
      continue
    const row = a.closest(
      'tr, li, .basket-item, .cart-item, .cart__item, .table-list__item'
    )
    if (!promelec) {
      // Platan's center block can include other tables below the basket.
      const table = a.closest('table')
      if (!row || !table || !root.contains(table)) continue
      const heading = table.querySelector('thead, tr')?.innerText || ''
      if (
        !/кол(?:ичество|[-.\s]*во)/i.test(heading) &&
        !row.closest('form[action*="shop_basket.pl"]') &&
        !row.querySelector('input[name^="count"], input.basket-count')
      )
        continue
    }
    // Skip an existing link even if the store does not expose its quantity.
    // Read the quantity only from an unambiguous, single-product row.
    items[href] ??= null
    if (
      !row ||
      !root.contains(row) ||
      [...row.querySelectorAll('a[href]')].some(
        other => product.test(hrefOf(other)) && hrefOf(other) !== href
      )
    )
      continue
    const fields = [...row.querySelectorAll('input')].filter(
      input =>
        ['text', 'number'].includes(input.type) &&
        input.offsetWidth &&
        /^\d+$/.test(input.value)
    )
    if (fields.length === 1) items[href] = Number(fields[0].value)
  }
  if (Object.keys(items).length) return isEmpty ? null : items
  return isEmpty ? items : null
}

export async function addProduct({ store, url, quantity, price }, pageUrl) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const q = selector => document.querySelector(selector)
  const num = text =>
    Number(text?.replace(/\s|шт\.?|₽|руб\.?/gi, '').replace(',', '.'))
  if (location.href !== pageUrl) return 'Карточка изменилась при загрузке'
  let field,
    button,
    minimum,
    step = 1,
    stock,
    currentPrice
  if (store === 'chipdip') {
    field = q('#ordering input.ordering__value_quantity')
    button = q('#ordering button.add2cart')
    if (!field && !button)
      return 'Нет формы заказа. Откройте карточку и проверьте доступ'
    const id = field?.dataset.itemid
    const suffix = url.match(/-(\d{6,})$/)?.[1]
    if (!id || field.id !== 'qty_' + id || (suffix && suffix !== id))
      return 'Не удалось проверить артикул'
    minimum = Number(field.dataset.min || field.min || 1)
    step = Number(field.dataset.step || field.step || 1)
    const tag = q('#ordering [itemprop="price"]')
    if (tag) currentPrice = num(tag.content || tag.textContent)
    const count = q('#ordering [itemprop="inventoryLevel"]')
    if (count) stock = num(count.content || count.textContent)
  } else if (store === 'platan') {
    // Platan encodes the warehouse prefix separately from the numeric ID.
    const [, prefix, id] = url.match(/id=(ps)?(\d+)$/)
    const form = q('form[id="form' + id + '"][onsubmit]')
    const args = form
      ?.getAttribute('onsubmit')
      ?.match(/basket_add\('(\d+)',\s*'(\d+)',\s*'(\d+)'\)/)
    if (
      !args ||
      args[1] !== id ||
      (form.querySelector('[name=ps]')?.value || '') !== (prefix || '') ||
      form.querySelector('[name=nom_n]')?.value !== id ||
      form.querySelector('[name=action]')?.value !== 'add'
    )
      return 'Проверьте предложение Платана'
    field = form.querySelector('input.basket-count[name=count]')
    button = form.querySelector('button.btn-success')
    minimum = Number(args[2])
    stock = Number(args[3])
    const table = form.closest('table')
    const tiers = [
      ...(table?.innerText || '').matchAll(/от\s+(\d+)\s*-\s*([\d.,]+)\s*руб/gi)
    ]
      .filter(m => Number(m[1]) <= Math.max(quantity, minimum))
      .sort((a, b) => b[1] - a[1])
    if (tiers.length) currentPrice = num(tiers[0][2])
  } else if (store === 'promelec') {
    const root = q('.js-product-price-avail')
    button = root?.querySelector('a.jsAddGoodsToBasket[href="#"]')
    if (
      !button ||
      button.dataset.archive !== '0' ||
      q('link[rel=canonical]')?.href !== url
    )
      return 'Проверьте карточку'
    const fields = [...root.querySelectorAll('input.jsProductAmount')]
    if (fields.some(input => Number(input.value) !== 0))
      return 'Количество уже указано'
    const rowMinimum = row =>
      num(
        row?.querySelector('.jsMinAmount, .col-table_6 .table-list__counter')
          ?.textContent
      )
    const rows = fields.filter(input => {
      const row = input.closest('li.table-popup-list__item')
      return (
        row &&
        input.offsetWidth &&
        /^в\s+наличии$/i.test(
          row
            .querySelector('.col-table_3 .table-list__counter')
            ?.textContent.trim() || ''
        ) &&
        num(
          row.querySelector('.col-table_4 .table-list__counter')?.textContent
        ) >= Math.max(quantity, rowMinimum(row))
      )
    })
    if (rows.length !== 1) return 'Выберите склад вручную'
    field = rows[0]
    const row = field.closest('li')
    minimum = rowMinimum(row)
    const tier = [...row.querySelectorAll('[data-min-qty][data-index]')]
      .filter(el => Number(el.dataset.minQty) <= Math.max(quantity, minimum))
      .sort((a, b) => b.dataset.minQty - a.dataset.minQty)[0]
    if (tier)
      currentPrice = num(
        [...row.querySelectorAll('[data-index-price]')].find(
          el => el.dataset.indexPrice === tier.dataset.index
        )?.textContent
      )
  } else return 'Только вручную'
  const valid = () =>
    location.href === pageUrl &&
    field?.isConnected &&
    field.offsetWidth &&
    !field.disabled &&
    !field.readOnly &&
    button?.isConnected &&
    button.offsetWidth &&
    !button.disabled &&
    !button.classList.contains('disabled') &&
    button.getAttribute('aria-disabled') !== 'true' &&
    button.innerText.trim().toLowerCase() ===
      (store === 'chipdip' ? 'добавить в корзину' : 'в корзину')
  if (!valid()) return 'Форма недоступна. Проверьте вход и наличие'
  // The live card can impose a minimum absent from the search result.
  // Only the minimum is automatic. A larger step adjustment needs review.
  if (
    ![minimum, step].every(
      n => Number.isSafeInteger(n) && n >= 1 && n <= 100000
    )
  )
    return 'Не удалось определить минимальную партию или шаг'
  const original = quantity
  quantity =
    minimum + Math.max(0, Math.ceil((quantity - minimum) / step)) * step
  if (
    quantity > 100000 ||
    (field.maxLength > 0 && String(quantity).length > field.maxLength) ||
    (field.max && quantity > Number(field.max))
  )
    return 'Количество ' + quantity + ' шт. превышает лимит'
  if (Number.isFinite(stock) && stock < quantity)
    return 'Недостаточно на складе'
  if (price != null && Number.isFinite(currentPrice) && currentPrice > price)
    return 'Цена выросла до ' + currentPrice + ' ₽/шт.'
  if (original >= minimum && original !== quantity)
    return { suggested: quantity, minimum, step }
  field.value = String(quantity)
  for (const type of ['input', 'change'])
    field.dispatchEvent(new Event(type, { bubbles: true }))
  await sleep(450)
  if (!valid() || field.value !== String(quantity) || !field.checkValidity())
    return 'Магазин изменил количество или условия'
  button.click()
  return { added: quantity, minimum, step }
}
