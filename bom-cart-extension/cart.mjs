import {
  stores,
  parseLines,
  inspectCart,
  addProduct,
  productKey
} from './stores.mjs'

const notice = document.querySelector('#notice')
const sourceId = Number(location.hash.slice(1))
const money = new Intl.NumberFormat('ru-RU', {
  style: 'currency',
  currency: 'RUB'
})
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function node(parent, tag, text, className = '') {
  const el = document.createElement(tag)
  el.textContent = text ?? ''
  el.className = className
  parent.append(el)
  return el
}
function link(parent, url, text) {
  const a = node(parent, 'a', text)
  a.href = url
  a.target = '_blank'
  a.rel = 'noreferrer'
}
async function inject(tabId, func, args = []) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args
  })
  if (frame?.result === undefined) throw Error()
  return frame.result
}
function readParser() {
  return inject(sourceId, () => ({
    origin: location.origin,
    raw:
      document.querySelector('#app [data-bom-cart-v1]')?.dataset.bomCartV1 ??
      null
  }))
}

// Retry page loading only before the script could have clicked a store button.
class LoadError extends Error {}

function matchesPage(expected, actual, isCart) {
  if (!actual) return false
  if (isCart)
    return (
      actual.split(/[?#]/)[0].replace(/\/$/, '') === expected.replace(/\/$/, '')
    )
  return productKey(expected) === productKey(actual)
}

// Elitan can display a technical warning or an alternative instead of
// submitting the item. Only the user may act on that dialog.
function elitanResponse(pageUrl) {
  if (location.href !== pageUrl) return 'changed'
  const visible = selector => document.querySelector(selector)?.offsetWidth
  const msg = document.querySelector('.PopupMessage .PopupMsg')
  if (msg?.offsetWidth) {
    if (/товар добавлен в корзину/i.test(msg.innerText)) return 'success'
    return { message: msg.innerText.trim().replace(/\s+/g, ' ').slice(0, 220) }
  }
  if (visible('.warning_product')) return 'warning'
  if (visible('#parent_popup') || visible('.PopupMessageBig')) return 'dialog'
  return 'waiting'
}

async function waitForElitan(tabId, pageUrl, status) {
  let deadline = Date.now() + 12000
  let prompted = false
  while (Date.now() < deadline) {
    const state = await inject(tabId, elitanResponse, [pageUrl])
    if (state === 'success') {
      if (prompted && (await chrome.tabs.get(tabId)).active) {
        const panel = await chrome.tabs.getCurrent()
        await chrome.tabs.update(panel.id, { active: true })
      }
      return {}
    }
    if (state?.message) return { message: 'Элитан — ' + state.message }
    if (state === 'changed') break
    if (!prompted && (state === 'warning' || state === 'dialog')) {
      status.textContent = 'Ответьте на запрос Элитана в открытой карточке'
      await chrome.tabs.update(tabId, { active: true })
      prompted = true
      deadline = Date.now() + 120000
    }
    await sleep(300)
  }
  return prompted
    ? {
        pending: true,
        message: 'Проверьте открытое окно Элитана и выполните сверку'
      }
    : {}
}

async function visit(url, func, args, status) {
  const isCart = func === inspectCart
  const tab = await chrome.tabs.create({ url, active: false })
  let pageUrl
  let keepOpen = false
  try {
    const deadline = Date.now() + 25000
    while (Date.now() < deadline) {
      const current = await chrome.tabs.get(tab.id)
      if (
        current.status === 'complete' &&
        !current.pendingUrl &&
        current.url &&
        current.url !== 'about:blank'
      ) {
        if (!matchesPage(url, current.url, isCart))
          throw new LoadError('Магазин перенаправил на другую страницу')
        pageUrl = current.url
        // Verify access before starting any operation that may write.
        if (!isCart) {
          const ready = await inject(tab.id, () => location.href, []).catch(
            () => null
          )
          if (ready !== pageUrl)
            throw new LoadError('Не удалось открыть карточку')
        }
        let result
        // Wait outside the injected script: navigating after a click must
        // not destroy the response, nor should we close a pending request.
        try {
          result = await inject(tab.id, func, [...args, pageUrl])
          if (!isCart && args[0].store === 'elitan') {
            // A detached input is reported only before the first click.
            if (result?.refreshed) {
              status.textContent =
                'Элитан обновил остатки. Заново проверяю партию…'
              result = await inject(tab.id, func, [...args, pageUrl])
              if (result?.refreshed)
                return 'Элитан обновляет партии. Повторите позже'
            }
            if (result?.added) {
              const response = await waitForElitan(tab.id, pageUrl, status)
              keepOpen = !!response.pending
              return { ...result, ...response }
            }
          }
          return result
        } finally {
          if (
            !isCart &&
            (result == null || (result.added && args[0].store !== 'elitan'))
          )
            await sleep(2000)
        }
      }
      await sleep(250)
    }
    throw new LoadError('Страница не загрузилась за 25 секунд')
  } finally {
    const current = await chrome.tabs.get(tab.id).catch(() => null)
    if (
      !keepOpen &&
      current?.url &&
      !current.active &&
      !current.pendingUrl &&
      (current.url === pageUrl || current.url === url)
    )
      await chrome.tabs.remove(tab.id).catch(() => {})
  }
}

async function openProduct(line, status, stopped) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await visit(line.url, addProduct, [line], status)
    } catch (error) {
      if (!(error instanceof LoadError)) return null // Click may have happened.
      if (attempt || stopped() || error.message.includes('перенаправил'))
        return error.message
      status.textContent = 'Повторяю загрузку карточки…'
      await sleep(1200)
      if (stopped()) return 'Загрузка прервана'
    }
  }
}

// Only repeat reads after a possible click. Never resubmit an uncertain write.
async function readCart(store, status, expected) {
  let reason
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) {
      status.textContent = 'Повторно проверяю корзину…'
      await sleep(1200 * attempt)
    }
    try {
      const result = await visit(store.cart, inspectCart, [
        store.cart,
        store.product.source
      ])
      if (!result || result.error) {
        reason =
          result?.error ||
          'Не удалось распознать корзину. Проверьте вход в магазин.'
        continue
      }
      const items = new Map()
      for (const [url, quantity] of Object.entries(result)) {
        const key = productKey(url)
        if (quantity != null || !items.has(key)) items.set(key, quantity)
      }
      if (!expected || items.has(expected) || attempt === 2) return items
    } catch (error) {
      reason =
        error instanceof LoadError
          ? error.message
          : 'Нет доступа к вкладке корзины.'
    }
  }
  throw Error(reason)
}

function showQuantity(row, quantity, minimum, step) {
  const { line, amount, total } = row
  line.quantity = quantity
  amount.textContent = quantity
  if (quantity !== line.requested)
    node(amount, 'small', 'мин. ' + minimum + ' · шаг ' + step)
  total.textContent =
    line.price == null ? '—' : money.format(line.price * quantity)
}

function compareQuantity(row, actual) {
  const { status, line } = row
  row.complete = true
  row.box.checked = false
  row.uncertain = actual !== line.quantity
  status.className = row.uncertain ? 'warn' : 'ok'
  if (actual == null)
    status.textContent = 'Количество не распознано. Проверьте вручную'
  else if (row.uncertain)
    status.textContent =
      'В корзине ' +
      actual +
      ' шт. вместо ' +
      line.quantity +
      '. Проверьте вручную'
  else status.textContent = 'В корзине ' + actual + ' шт.'
  return !row.uncertain
}

async function checkCart(store, rows, feedback) {
  feedback.textContent = 'Сверяю позиции с корзиной…'
  const items = await readCart(store, feedback)
  let confirmed = 0,
    missing = 0,
    review = 0
  for (const row of rows) {
    const key = productKey(row.line.url)
    if (items.has(key)) {
      if (compareQuantity(row, items.get(key))) confirmed++
      else review++
    } else {
      row.complete = false
      row.status.className = 'warn'
      row.status.textContent =
        'Нет в корзине' + (row.line.problem ? ' · ' + row.line.problem : '')
      if (row.uncertain) row.status.textContent += ' · проверьте перед повтором'
      missing++
    }
  }
  feedback.textContent =
    'Совпало по количеству ' +
    confirmed +
    ' из ' +
    rows.length +
    '. Нет в корзине ' +
    missing +
    ', требуют проверки ' +
    review +
    '. Корзина не изменена.'
}

async function fill(store, rows, feedback, stopped) {
  let added = 0
  let existing = 0
  let skipped = 0
  let raised = 0
  let uncertain = 0
  let reason = ''
  const seen = new Set()
  let items
  feedback.textContent = 'Проверяю корзину…'
  try {
    items = await readCart(store, feedback)
  } catch (error) {
    reason = error.message
  }

  for (const [index, row] of rows.entries()) {
    if (reason || stopped()) break
    const { line, status, box } = row
    const key = productKey(line.url)
    feedback.textContent =
      'Проверяю позицию ' + (index + 1) + ' из ' + rows.length
    status.className = 'warn'
    box.checked = false
    if (items.has(key)) {
      if (compareQuantity(row, items.get(key))) existing++
      else uncertain++
      continue
    }
    if (seen.has(key)) {
      status.textContent = 'Этот артикул уже обрабатывался. Проверьте корзину'
      skipped++
      continue
    }

    status.textContent = 'Открываю карточку…'
    const result = await openProduct(line, status, stopped)
    if (typeof result === 'string' || result?.suggested) {
      if (result.suggested) {
        const { suggested, minimum, step } = result
        showQuantity(row, suggested, minimum, step)
        row.suggested = true
        status.textContent =
          (line.requested < minimum ? 'Минимум ' + minimum : 'Шаг ' + step) +
          ' шт. Отметьте для добавления ' +
          suggested +
          ' шт.'
      } else {
        status.textContent = 'Пропущено. ' + result
      }
      skipped++
      continue
    }

    seen.add(key)
    const adjusted = result?.added > line.quantity
    if (adjusted) showQuantity(row, result.added, result.minimum, result.step)
    status.textContent = result?.added
      ? 'Проверяю добавление…'
      : 'Потерян ответ карточки. Проверяю корзину…'
    try {
      items = await readCart(store, status, key)
    } catch (error) {
      reason = error.message
    }
    if (result?.pending) reason ||= result.message
    if (reason || !items.has(key)) {
      // Keep this line out of bulk selection until the user verifies it.
      status.textContent =
        (result?.message ||
          (result?.added ? 'Нет подтверждения' : 'Нет ответа карточки')) +
        '. Проверьте корзину перед повтором'
      row.uncertain = true
      uncertain++
      continue
    }
    if (!compareQuantity(row, items.get(key))) {
      uncertain++
      continue
    }
    if (adjusted) {
      status.textContent +=
        ' · минимальная партия вместо ' + line.requested + ' шт.'
      raised++
    }
    added++
  }
  const processed = added + existing + skipped + uncertain
  feedback.textContent = [
    reason || stopped() ? 'Остановлено. ' + reason : '',
    'Проверено ' + processed + ' из ' + rows.length + '.',
    'Добавлено ' +
      added +
      ', уже в корзине ' +
      existing +
      ', пропущено ' +
      skipped +
      ', требуют проверки ' +
      uncertain +
      ', в очереди ' +
      (rows.length - processed) +
      '.',
    raised ? 'До минимальной партии увеличено ' + raised + '.' : '',
    'Сверьте количество и цены на сайте.'
  ]
    .filter(Boolean)
    .join(' ')
  // Keep diagnostics visible when nothing reached Elitan's basket.
  if (store !== stores.elitan || added || existing)
    await chrome.tabs.create({ url: store.cart })
}

function render(store, lines, source) {
  const section = node(document.querySelector('#stores'), 'section')
  const heading = node(section, 'div', '', 'actions')
  node(heading, 'h2', store.name)
  const mark = node(heading, 'button', 'Отметить все', 'secondary')
  const clear = node(heading, 'button', 'Снять все', 'secondary')
  const counter = node(heading, 'span')
  const table = node(node(section, 'div', '', 'scroll'), 'table')
  const head = node(node(table, 'thead'), 'tr')
  for (const label of [
    '',
    'Карточка',
    'Нужно',
    'К заказу',
    'Сумма ≈',
    'Статус'
  ])
    node(head, 'th', label)
  const body = node(table, 'tbody')
  const rows = lines.map(line => {
    const tr = node(body, 'tr')
    const box = node(node(tr, 'td'), 'input')
    box.type = 'checkbox'
    box.setAttribute('aria-label', line.title)
    box.disabled = !!line.problem
    box.checked =
      !!store.cart && !line.review && !line.problem && !line.alternative
    const title = node(tr, 'td')
    link(title, line.url, line.title)
    node(title, 'small', new URL(line.url).pathname)
    node(tr, 'td', line.requested)
    const amount = node(tr, 'td', '—')
    const total = node(tr, 'td', '—')
    // Selection warnings remain visible when cart checks update the status.
    const warning = [
      line.review && 'Проверьте выбор',
      line.alternative && 'Выбрано в нескольких магазинах'
    ]
      .filter(Boolean)
      .join(' · ')
    if (warning) node(title, 'small', warning, 'warn')
    const status = node(
      tr,
      'td',
      line.problem || 'К проверке',
      line.problem ? 'warn' : ''
    )
    const row = { box, status, line, amount, total, complete: false }
    if (line.quantity) showQuantity(row, line.quantity, line.min, line.step)
    return row
  })
  const selected = () =>
    rows.filter(r => r.box.checked && !r.complete && !r.line.problem)
  const canMark = r =>
    !r.box.disabled &&
    !r.uncertain &&
    !(store === stores.dko_electronshik && r.suggested)
  function updateSelection() {
    const count = selected().length
    counter.textContent = 'Выбрано ' + count + ' из ' + rows.length
    mark.disabled = !rows.some(r => canMark(r) && !r.box.checked)
    clear.disabled = count === 0
  }
  function selectAll(checked) {
    for (const row of rows) {
      if (checked ? canMark(row) : !row.box.disabled) row.box.checked = checked
    }
    updateSelection()
    if (store.cart) update()
  }
  mark.onclick = () => selectAll(true)
  clear.onclick = () => selectAll(false)
  table.addEventListener('change', updateSelection)
  updateSelection()
  if (!store.cart) {
    node(
      section,
      'p',
      'Откройте карточки и добавьте товары вручную. Галочкой можно отметить готовые позиции.'
    )
    return
  }
  const actions = node(section, 'div', '', 'actions')
  const submit = node(actions, 'button')
  const check = node(actions, 'button', 'Сверить с корзиной', 'secondary')
  const stop = node(actions, 'button', 'Остановить после позиции')
  stop.hidden = true
  link(actions, store.cart, 'Открыть корзину')
  const feedback = node(section, 'p')
  feedback.setAttribute('role', 'status')
  const problems = node(section, 'ul', '', 'warn')
  function update() {
    const list = selected()
    submit.disabled = !list.length
    const sum = list.every(r => r.line.price != null)
      ? ' · ≈ ' +
        money.format(
          list.reduce((s, r) => s + r.line.quantity * r.line.price, 0)
        )
      : ''
    submit.textContent = list.length
      ? 'Добавить в корзину (' + list.length + ')' + sum
      : 'Выберите товары'
  }
  table.addEventListener('change', update)
  update()
  check.onclick = () => run(true)
  submit.onclick = () => run(false)
  async function run(readOnly) {
    const list = selected()
    const rounded = list
      .filter(r => r.suggested)
      .map(
        ({ line }) =>
          line.title + ' — ' + line.requested + ' → ' + line.quantity + ' шт.'
      )
    if (
      !readOnly &&
      (!list.length ||
        !confirm(
          store.name +
            ' — ' +
            submit.textContent +
            '?\n' +
            (store === stores.dko_electronshik
              ? 'Если склад требует больше, подтвердите количество отдельно. '
              : 'Если магазин требует больше, добавится минимальная партия. ') +
            'Уже найденные товары будут пропущены. Заказ оформляете вы.' +
            (list.some(r => r.uncertain)
              ? '\nПроверьте, что товары без подтверждения не были добавлены ранее.'
              : '') +
            (rounded.length
              ? '\n\nС учётом минимальной партии и кратности\n' +
                rounded.join('\n')
              : '')
        ))
    )
      return
    let stopped = false
    stop.onclick = () => {
      stopped = true
      stop.disabled = true
    }
    submit.disabled = check.disabled = true
    problems.replaceChildren()
    mark.disabled = clear.disabled = true
    rows.forEach(r => (r.box.disabled = true))
    try {
      await navigator.locks.request(
        'bom-cart',
        { ifAvailable: true },
        async lock => {
          if (!lock) {
            feedback.textContent =
              'Уже выполняется добавление. Дождитесь завершения.'
            return
          }
          const latest = await readParser()
          if (latest.raw !== source.raw || latest.origin !== source.origin)
            throw Error()
          if (readOnly) {
            try {
              await checkCart(store, rows, feedback)
            } catch (error) {
              feedback.textContent = 'Сверка не выполнена. ' + error.message
              return
            }
          } else {
            stop.hidden = false
            stop.disabled = false
            await fill(store, list, feedback, () => stopped)
          }
          for (const row of readOnly ? rows : list) {
            if (row.status.className !== 'warn') continue
            const item = node(problems, 'li')
            link(item, row.line.url, row.line.title)
            item.append(' — ' + row.status.textContent)
          }
        }
      )
    } catch {
      feedback.textContent =
        'Проверьте вкладку парсера и откройте расширение заново.'
    } finally {
      check.disabled = false
      stop.hidden = true
      rows.forEach(r => (r.box.disabled = r.complete || !!r.line.problem))
      updateSelection()
      update()
    }
  }
}

try {
  const source = await readParser()
  const lines = parseLines(source.raw)
  document.querySelector('#source').textContent = 'Источник — ' + source.origin
  notice.textContent =
    'Проверьте отмеченные товары. Цены ориентировочные. Не меняйте корзину во время добавления. Заказ и оплата остаются за вами.'
  for (const [key, store] of Object.entries(stores)) {
    const group = lines.filter(line => line.store === key)
    if (group.length) render(store, group, source)
  }
} catch {
  notice.className = 'warn'
  notice.textContent =
    'Нет подходящего списка. Откройте обновлённый BOM Parser, остановите поиск, отметьте карточки и нажмите значок расширения на вкладке парсера.'
}
