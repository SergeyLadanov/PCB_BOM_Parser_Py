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
    cart: 'https://www.elitan.ru/order/basket',
    product: /^https:\/\/www\.elitan\.ru\/price\/item[1-9]\d*$/
  },
  dko_electronshik: {
    name: 'Электронщик',
    cart: 'https://www.electronshik.ru/cart',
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
      (line.lotId !== undefined &&
        (store !== 'elitan' ||
          typeof line.lotId !== 'string' ||
          !/^[a-f\d]{32}$/i.test(line.lotId))) ||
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
  // Chrome encodes non-ASCII part names on navigation.
  if (stores.dko_electronshik.product.test(clean))
    return new URL(clean).href.replace(/%[\da-f]{2}/gi, s => s.toUpperCase())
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
  const elitan = location.hostname === 'www.elitan.ru'
  if (elitan || location.hostname === 'www.electronshik.ru') {
    const root = document.querySelector(
      elitan ? '.main_block_content' : '#cart_content, .cart-lines'
    )
    let rows, cart
    if (elitan) {
      rows = root?.querySelectorAll('.basket_div tr.basket_tr')
      const count = root
        ?.querySelector('#current_basket_select option:checked')
        ?.textContent.match(/\((\d+)\)\s*$/)?.[1]
      if (count != null && Number(count) !== rows.length) return null
      if (!rows?.length) {
        const message = root?.querySelector('h1 + b')?.textContent.trim()
        return count === '0' || message === 'Корзина пуста' ? items : null
      }
    } else {
      // Deleted products share the same tbody IDs and links as active ones.
      // Only their restore button identifies them, even in an empty basket.
      rows = Array.from(
        root?.querySelectorAll('tbody[id^="item_line-"], .cart-lines-item') ??
          []
      ).filter(row => !row.querySelector('input[data-deleted="1"]'))
      if (
        (root?.querySelectorAll('input.cart_item_cbx').length ?? 0) !==
        rows.length
      )
        return null
      // Read only the JSON literal. The site publishes [] for an empty cart.
      const script = [...document.scripts].find(s =>
        /^\s*window\.Cart\s*=/.test(s.textContent)
      )
      if (script) {
        const json = script.textContent.match(
          /^\s*window\.Cart\s*=\s*(\{[\s\S]*?\}|\[\s*\])\s*(?:;|$)/
        )?.[1]
        if (!json) return null
        try {
          cart = new Map(Object.entries(JSON.parse(json)))
        } catch {
          return null
        }
        if (cart.size !== rows.length) return null
      }
      if (!rows.length) {
        const content = root ?? document
        return content.querySelector('h1')?.innerText.trim() ===
          'Корзина пуста' && content.querySelector('#items_at_cart')
          ? items
          : null
      }
    }
    for (const row of rows) {
      const links = new Set(
        [...row.querySelectorAll('a[href]')]
          .map(a => a.href.split(/[?#]/)[0].replace(/\/$/, ''))
          .filter(href => product.test(href))
      )
      // Never treat an unreadable line as a missing product.
      if (links.size !== 1) return null
      const [href] = links
      const data = row.querySelector('input.cart_item_cbx')?.dataset
      let value = elitan
        ? row.querySelector(
            '.update_item_basket2 input[type=number][name=count]'
          )?.value
        : data?.qty
      if (cart) {
        const prices = cart.get(data?.pnid)?.prices
        const amounts =
          prices && typeof prices === 'object' ? Object.values(prices) : []
        const total =
          amounts.length && amounts.every(n => /^[1-9]\d{0,8}$/.test(n))
            ? amounts.reduce((sum, n) => sum + Number(n), 0)
            : null
        value = value == null || Number(value) === total ? total : null
      }
      items[href] =
        !Object.hasOwn(items, href) && /^[1-9]\d{0,8}$/.test(value)
          ? Number(value)
          : null
    }
    return items
  }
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

export async function addProduct(
  { store, url, quantity, price, available, lotId },
  pageUrl
) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
  const q = selector => document.querySelector(selector)
  // Both warehouse lists are populated after the load event.
  const waitFor = async ready => {
    const end = Date.now() + 10000
    while (location.href === pageUrl && Date.now() < end) {
      if (ready()) return true
      await sleep(200)
    }
    return false
  }
  const num = text =>
    Number(text?.replace(/\s|шт\.?|₽|руб\.?/gi, '').replace(',', '.'))
  if (location.href !== pageUrl) return 'Карточка изменилась при загрузке'
  let field,
    button,
    minimum,
    step = 1,
    stock,
    currentPrice,
    checkOffer = () =>
      button.innerText.trim().toLowerCase() ===
      (store === 'chipdip' ? 'добавить в корзину' : 'в корзину')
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
  } else if (store === 'elitan') {
    const id = url.match(/\/price\/item(\d+)$/)?.[1]
    if (!id || q('.bignote_price [itemprop=sku]')?.textContent.trim() !== id)
      return 'Не удалось проверить артикул Элитана'
    const table = '#search_bignote table.grads_' + id
    const expand = '#search_bignote .show_grad#link_grad_' + id
    await waitFor(() => q(table)?.offsetWidth || q(expand)?.offsetWidth)
    if (!q(table)?.offsetWidth) {
      const link = q(expand)
      if (!link?.offsetWidth || link.classList.contains('not_aut'))
        return 'Войдите в Элитан для просмотра партий'
      link.click()
      if (!(await waitFor(() => q(table)?.offsetWidth)))
        return 'Не удалось загрузить партии Элитана'
    }
    // ApiUpdate can replace every row after the first prices appear.
    // Wait for a stable set of controls, including the actual price breaks.
    const forms = () => [
      ...document.querySelectorAll(table + ' tr.itemtr form.addbasketform')
    ]
    let previous
    if (
      !(await waitFor(() => {
        const current = forms()
        const stable =
          current.length &&
          current.length === previous?.length &&
          current.every((form, i) => form === previous[i])
        previous = current
        return stable && q(table + ' tr.normal_grad a')
      }))
    )
      return 'Элитан не загрузил партии с ценами. Проверьте вход в магазин'
    const choices = []
    for (const form of forms()) {
      // Exclude blitz purchases, price requests, express and update buttons.
      const add = form.querySelector('button#add_basket_button')
      const input = form.querySelector('input.countitem[name=kolich]')
      const lot = form.querySelector('[name=id]')?.value
      if (
        !lot ||
        input?.id !== lot ||
        !input.offsetWidth ||
        !add?.offsetWidth ||
        form.querySelector('[name=typebasket]')?.value !== '' ||
        form.querySelector('[name=new_extra]')?.value !== '0'
      )
        continue
      if (Number(input.value) !== 0) return 'Количество уже указано'
      const row = form.closest('tr.itemtr')
      const count = num(
        row.querySelector('.listProductStock .spc1')?.textContent
      )
      const pack = form.querySelector('.tbpack')
      const increment = pack ? num(pack.querySelector('span')?.textContent) : 1
      const tiers = [
        ...row.querySelectorAll('.listProductPrice tr.normal_grad a')
      ].map(a => num(a.textContent))
      const min = Math.ceil(Math.min(...tiers) / increment) * increment
      const delay = form.querySelector('[name=term_delay]')?.value
      if (
        Number.isSafeInteger(count) &&
        count >= Math.max(Math.ceil(quantity / increment) * increment, min) &&
        Number.isSafeInteger(min) &&
        min > 0 &&
        Number.isSafeInteger(increment) &&
        increment > 0
      )
        choices.push({
          input,
          add,
          count,
          min,
          increment,
          form,
          lot,
          days: /^\d+$/.test(delay) ? Number(delay) : null
        })
    }
    if (!choices.length)
      return 'Нет доступной складской партии с нужным количеством'
    // An older search may lack a lot ID. For equal quantities use the
    // parser's ranking (shortest lead time, then largest available stock).
    const matches = choices.filter(c => c.count === available)
    let candidates = lotId
      ? choices.filter(c => c.lot === lotId)
      : matches.length
        ? matches
        : choices
    if (!candidates.length) return 'Выбранная партия недоступна. Обновите поиск'
    if (candidates.length > 1) {
      const exact = candidates.filter(
        c => c.min <= quantity && quantity % c.increment === 0
      )
      if (exact.length) candidates = exact
      if (exact.length > 1 && exact.every(c => c.days != null)) {
        const days = Math.min(...exact.map(c => c.days))
        const fastest = exact.filter(c => c.days === days)
        const count = Math.max(...fastest.map(c => c.count))
        candidates = fastest.filter(c => c.count === count)
      }
    }
    if (candidates.length !== 1)
      return 'Проверьте партию и склад Элитана вручную'
    const choice = candidates[0]
    field = choice.input
    button = choice.add
    minimum = choice.min
    step = choice.increment
    stock = choice.count
    checkOffer = () =>
      button.form === choice.form &&
      field.form === choice.form &&
      button.id === 'add_basket_button' &&
      choice.form.querySelector('[name=id]')?.value === choice.lot &&
      choice.form.querySelector('[name=typebasket]')?.value === '' &&
      choice.form.querySelector('[name=new_extra]')?.value === '0' &&
      /добавить\s+в\s+корзину\s*\(со склада\)/i.test(button.innerText)
  } else if (store === 'dko_electronshik') {
    const table = q('#item_offers')
    const product = q('link[itemprop=url]')
    // Keep percent encoding in sync with productKey in this isolated script.
    const cardKey = href =>
      href
        .split(/[?#]/)[0]
        .replace(/\/$/, '')
        .replace(/%[\da-f]{2}/gi, s => s.toUpperCase())
    if (
      !table ||
      table.dataset.deleted !== '0' ||
      table.dataset.action !== 'view' ||
      !product?.href ||
      cardKey(product.href) !== cardKey(new URL(url).href) ||
      table.dataset.curr_code !== 'RUR'
    )
      return 'Проверьте карточку Электронщика и валюту'
    const ready = await waitFor(
      () =>
        table.querySelector('#offers input.offer_qty_dms[id$="-qty"]') &&
        q('input#add_to_cart:enabled')?.offsetWidth
    )
    if (!ready) return 'Не удалось загрузить предложения складов'
    button = q('input#add_to_cart')
    const inputs = () => [
      ...table.querySelectorAll('#offers input[id$="-qty"]')
    ]
    // The shared button submits every warehouse. Never clear another entry.
    const clean = selected =>
      inputs().every(el => el === field || Number(el.value) === 0) &&
      [...table.querySelectorAll('#offers .dms_qty_input')].every(
        el =>
          el.dataset.qty_in_cart === '0' &&
          (el === selected || Number(el.value) === 0)
      )
    if (!clean()) return 'Количество уже указано'
    let offers
    try {
      offers = JSON.parse(table.querySelector('#offers #dms-json').textContent)
    } catch {
      return 'Не удалось прочитать условия складов'
    }
    const choices = []
    for (const input of inputs()) {
      const index = input.id.match(/^dms-(\d+)-qty$/)?.[1]
      const row = input.closest('tr.dms_offer')
      if (
        !index ||
        row?.id !== 'dms-offer-' + index ||
        !input.offsetWidth ||
        input.disabled ||
        input.readOnly ||
        row.classList.contains('element-invisible--seo-friendly') ||
        /под заказ|предзаказ|нет в наличии/i.test(row.innerText)
      )
        continue
      const offer = offers?.[index]
      if (
        !offer ||
        ![offer.min, offer.max, offer.step].every(
          n => Number.isSafeInteger(n) && n > 0
        ) ||
        !Array.isArray(offer.prices)
      )
        continue
      const min = Math.ceil(offer.min / offer.step) * offer.step
      const amount = Math.max(
        min,
        Math.ceil(quantity / offer.step) * offer.step
      )
      const count = Number(
        row.querySelector('.offer-header-avail')?.dataset.qty
      )
      if (!Number.isSafeInteger(count) || amount > Math.min(offer.max, count))
        continue
      const tier = offer.prices.find(
        p => p.min_qty <= amount && amount <= p.max_qty
      )
      const cost = Number(tier?.price)
      if (!Number.isFinite(cost) || cost <= 0) continue
      choices.push({
        input,
        index,
        min,
        amount,
        count,
        cost,
        step: offer.step,
        immediate: !!row.querySelector(
          '.offer-header-dt .part_special_mark_inst'
        )
      })
    }
    const exact = choices.filter(c => c.amount === quantity)
    const candidates = exact.length ? exact : choices
    // Compare unit prices only for equal order quantities.
    const immediate = exact.filter(
      c => c.immediate && exact.every(other => c.cost <= other.cost)
    )
    const best = immediate.length ? immediate : candidates
    if (best.length !== 1) return 'Выберите склад Электронщика вручную'
    const choice = best[0]
    field = choice.input
    minimum = choice.min
    step = choice.step
    stock = choice.count
    currentPrice = choice.cost
    checkOffer = () => {
      const selected = table.querySelector('#dms-offer-qty-' + choice.index)
      return (
        button.id === 'add_to_cart' &&
        button.type === 'button' &&
        button.value === 'Купить' &&
        selected?.value === field.value &&
        clean(selected)
      )
    }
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
    checkOffer()
  if (!valid()) return 'Форма недоступна. Проверьте вход и наличие'
  // The live card can impose a minimum absent from the search result.
  // Electronshik may quote a reel of thousands for a single component.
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
  if (
    original !== quantity &&
    (original >= minimum || store === 'dko_electronshik')
  )
    return { suggested: quantity, minimum, step }
  field.value = String(quantity)
  for (const type of ['input', 'change'])
    field.dispatchEvent(new Event(type, { bubbles: true }))
  if (store === 'dko_electronshik')
    field.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }))
  await sleep(450)
  if (store === 'elitan' && !field.isConnected) return { refreshed: true }
  if (!valid() || field.value !== String(quantity) || !field.checkValidity())
    return 'Магазин изменил количество или условия'
  button.click()
  return { added: quantity, minimum, step }
}
