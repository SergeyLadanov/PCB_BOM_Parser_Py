import { Lookup, Offer, Part, Store, STORES } from './chipdip'
import { productKey } from '../../../bom-cart-extension/stores.mjs'

interface CartLine {
  store: Store
  url: string
  title: string
  requested: number
  quantity: number
  min: number
  step: number
  price: number | null
  available: number | null
  lotId?: string
  review: boolean
  alternative: boolean
  problem: string
}

// A quote can cover multiple BOM rows. Sum the actual selections, then
// apply the minimum and the increment once for the entire product.
export function cartLines(
  parts: Part[],
  results: Record<Store, Record<number, Lookup>>,
  choices: Record<Store, Record<number, Offer>>
) {
  const lines = new Map<string, CartLine>()
  for (const part of parts) {
    if (part.quantity === 0) continue
    const stores = STORES.filter(store => choices[store][part.id])
    for (const store of stores) {
      const chosen = choices[store][part.id]
      const lookup = results[store][part.id]
      const current = lookup?.offers.find(item => item.url === chosen.url)
      const offer = current ?? chosen
      const key = store + ':' + productKey(offer.url)
      const min = offer.min_lot ?? 1
      const step = offer.step ?? 1
      const price = offer.price_from ? null : (offer.price ?? null)
      const lotId = store === 'elitan' ? offer.lot_id : undefined
      const line: CartLine = lines.get(key) ?? {
        store,
        url: offer.url,
        title: offer.title,
        requested: 0,
        quantity: 0,
        min,
        step,
        price,
        ...(lotId ? { lotId } : {}),
        available: null,
        review: false,
        alternative: false,
        problem: ''
      }
      line.requested += part.quantity
      if (line.price !== price) line.price = null
      if (offer.available != null)
        line.available = Math.min(line.available ?? Infinity, offer.available)
      if (stores.length > 1) line.alternative = true
      if (
        !offer.verified ||
        offer.aggregate ||
        offer.status !== 'in_stock' ||
        offer.available == null ||
        lookup?.recommended !== offer.url ||
        lookup?.match !== 'exact'
      )
        line.review = true
      if (
        !current ||
        lookup.stale ||
        line.min !== min ||
        line.step !== step ||
        line.lotId !== lotId
      )
        line.problem = 'Обновите поиск и проверьте выбор'
      else if (
        ![min, step, part.quantity].every(n => Number.isSafeInteger(n) && n > 0)
      )
        line.problem = 'Проверьте количество и партию'
      else if (offer.status === 'order') line.problem = 'Под заказ'
      lines.set(key, line)
    }
  }
  for (const line of lines.values()) {
    const { min, step, requested, available } = line
    if (line.problem) continue
    line.quantity =
      min + Math.max(0, Math.ceil((requested - min) / step)) * step
    if (!Number.isSafeInteger(line.quantity) || line.quantity > 100000)
      line.problem = 'Проверьте количество'
    else if (available != null && line.quantity > available)
      line.problem = 'Недостаточно на складе'
  }
  return Array.from(lines.values())
}
