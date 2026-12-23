const store = 'https://www.chipdip.ru'
const product = /^https:\/\/www\.chipdip\.ru\/product0?\/[\w+.-]+$/u
let busy = false

// These two functions run in an isolated world on the store's visible pages.
function readOffers() {
  // Keep extraction inside the function injected into the store tab.
  function details(root, text) {
    const fields = {}
    const quantity = root?.querySelector?.('input.ordering__value_quantity')
    for (const [key, attr] of [['min_lot', 'min'], ['step', 'step']]) {
      const value = Number(quantity?.dataset[attr])
      if (Number.isSafeInteger(value) && value > 0) fields[key] = value
    }
    const lines = text.split(/[\r\n\t]+/).map(line => line.trim()).filter(Boolean)
    const stock = lines.find(line => /^(?:в наличии|нет в наличии|под заказ|на складе|наличие)(?:[\s:]|$)/i.test(line))
    const delivery = lines.find(line => /^(?:(?:срок )?(?:поставк[аи]|доставка)[:\s]|\d+(?:\s*[-–]\s*\d+)?\s+(?:рабочих )?(?:день|дня|дней)$)/i.test(line))
    if (stock) fields.stock = stock.slice(0, 80)
    if (delivery) fields.delivery = delivery.slice(0, 80)
    const prices = lines.filter(line => /^\d[\d\s]*(?:[.,]\d+)?\s*(?:₽|руб\.?|р\.)$/i.test(line))
    if (prices.length === 1) {
      const price = parseFloat(prices[0].replace(/\s/g, '').replace(',', '.'))
      if (price <= Number.MAX_SAFE_INTEGER) fields.price = price
    }
    return fields
  }
  if (/^\/product0?\//.test(location.pathname)) {
    const title = document.querySelector('#content_main h1')?.innerText
    const ordering = document.querySelector('#ordering')
    return title ? [{
      title: title.slice(0, 250), url: location.href,
      info: (document.querySelector('#product_ids')?.innerText || '').slice(0, 350),
      ...details(ordering, ordering?.innerText || '')
    }] : []
  }
  const offers = []
  for (const link of document.querySelectorAll('#itemlist tr[id^="item"] .name a[href*="/product"]')) {
    const row = link.closest('tr')
    const title = link.innerText.trim()
    if (title) offers.push({
      url: link.href, title: title.slice(0, 250),
      info: row.innerText.replace(title, '').trim().slice(0, 350),
      ...details(row, row.innerText.replace(title, ''))
    })
    if (offers.length === 8) break
  }
  return offers
}

async function addProduct(url, quantity) {
  const field = document.querySelector('#ordering input.ordering__value_quantity')
  const button = document.querySelector('#ordering button.add2cart')
  const badge = document.querySelector('#topbox_cart_qty')
  const number = url.match(/-(\d{6,})$/)?.[1]
  if (location.origin + location.pathname !== url || !field || !button || !badge ||
      !field.dataset.itemid || field.id !== 'qty_' + field.dataset.itemid ||
      (number && field.dataset.itemid !== number) ||
      button.innerText.trim() !== 'Добавить в корзину' || !button.offsetWidth || button.disabled) {
    return 'Карточка или кнопка недоступна'
  }
  const min = Number(field.dataset.min || 1)
  const step = Number(field.dataset.step || 1)
  if (quantity < min || (quantity - min) % step !== 0 ||
      (field.maxLength > 0 && String(quantity).length > field.maxLength)) {
    return 'Проверьте минимальную партию и кратность'
  }
  const before = badge.innerText
  field.value = String(quantity)
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  await wait(400)
  if (field.value !== String(quantity) || !field.isConnected || button.disabled || !button.isConnected ||
      button.innerText.trim() !== 'Добавить в корзину' || location.origin + location.pathname !== url) {
    return 'Магазин изменил количество'
  }
  button.click()
  for (let i = 0; i < 20; i++) {
    await wait(300)
    if (Number(badge.innerText) > Number(before)) return 'Счётчик корзины увеличился'
  }
  return 'Нет подтверждения. Проверьте корзину перед повтором'
}

function waitForLoad(tabId) {
  return new Promise((resolve, reject) => {
    function finish(ok) {
      clearTimeout(timer)
      chrome.tabs.onUpdated.removeListener(onUpdate)
      ok ? resolve() : reject(new Error('Истекло время загрузки'))
    }
    function onUpdate(id, change) {
      if (id === tabId && change.status === 'complete') finish(true)
    }
    const timer = setTimeout(() => finish(false), 22000)
    chrome.tabs.onUpdated.addListener(onUpdate)
    chrome.tabs.get(tabId).then(tab => {
      if (tab.status === 'complete' && tab.url?.startsWith(store + '/')) finish(true)
    }, () => finish(false))
  })
}

async function visit(url, func, args) {
  const tab = await chrome.tabs.create({ url, active: false })
  try {
    await waitForLoad(tab.id)
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func, args
    })
    if (frame.result == null) throw new Error('Нет ответа')
    return frame.result
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null)
    if (current && !current.active && current.url?.startsWith(store + '/')) {
      await chrome.tabs.remove(tab.id)
    }
  }
}

async function run({ action, items }) {
  const results = []
  for (const item of items) {
    if (action === 'search') {
      if (typeof item !== 'string' || !item.trim() || item.length > 300) throw new Error()
      results.push(await visit(store + '/search?searchtext=' + encodeURIComponent(item), readOffers, []))
    } else if (action === 'cart' && product.test(item.url) &&
        new URL(item.url).href === item.url && Number.isSafeInteger(item.quantity) && item.quantity > 0) {
      const status = await visit(item.url, addProduct, [item.url, item.quantity])
        .catch(() => 'Нет подтверждения. Проверьте корзину перед повтором')
      results.push(status)
      if (status.startsWith('Нет подтверждения')) break
    } else throw new Error()
  }
  if (action === 'cart') await chrome.tabs.create({ url: store + '/cart' })
  return { results }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!sender.tab || !/^http:\/\/(localhost|127\.0\.0\.1):(5003|5004|8080)\//.test(sender.url)) return
  if (busy) {
    reply({ error: 'Дождитесь завершения предыдущего запроса.' })
    return
  }
  busy = true
  run(message)
    .catch(() => ({ error: 'Не удалось обработать страницу магазина. Перед повтором проверьте корзину.' }))
    .then(reply)
    .finally(() => { busy = false })
  return true
})
