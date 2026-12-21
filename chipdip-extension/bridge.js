// Only the local parser can initiate a batch, after an explicit user action.
if (['5003', '5004', '8080'].includes(location.port) && document.getElementById('app')) {
  document.documentElement.dataset.chipdip = '1'
  window.addEventListener('bom-chipdip', async event => {
    const { id, action, items } = JSON.parse(JSON.stringify(event.detail))
    const reply = data => window.dispatchEvent(new CustomEvent('bom-chipdip-result', {
      detail: { id, ...data }
    }))
    if (!navigator.userActivation.isActive || !Array.isArray(items) ||
        !['cart', 'search'].includes(action) || !items.length || items.length > 10) {
      return reply({ error: 'Запустите подбор или добавление кнопкой в парсере (до 10 позиций).' })
    }
    const cart = action === 'cart'
    const question = cart
      ? 'Добавить в корзину «Чип и Дип»? Проверьте, что этих товаров ещё нет в корзине.\n\n' +
        items.map(item => item.url + ' × ' + item.quantity).join('\n')
      : 'Выполнить поиск в «Чип и Дип»? Запросов: ' + items.length
    if (!window.confirm(question)) return reply({ error: 'Отменено.' })
    try {
      reply(await chrome.runtime.sendMessage({ action, items }))
    } catch {
      reply({ error: 'Связь с расширением прервана. Проверьте корзину перед повтором.' })
    }
  })
}
