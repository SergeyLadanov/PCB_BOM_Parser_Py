export interface Offer {
  title: string
  url: string
  info: string
}

export interface Lookup {
  offers: Offer[]
  recommended?: string
  warning?: string
}

export interface Part {
  id: number
  designator: string
  name: string
  query: string
  quantity: number
}

export const groupParts = (parts: Part[]) => {
  const groups = new Map<string, Part[]>()
  for (const part of parts) {
    const key = JSON.stringify([part.name.trim(), part.query])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(part)
  }
  return Array.from(groups.values())
}

export function collectCart(parts: Part[], selected: Record<number, Offer>) {
  const cart = new Map<
    string,
    { url: string; title: string; quantity: number }
  >()
  for (const { id, quantity } of parts) {
    const offer = selected[id]
    if (!offer) continue
    const key = offer.url
    const total = (cart.get(key)?.quantity ?? 0) + quantity
    if (
      !Number.isSafeInteger(quantity) ||
      quantity <= 0 ||
      !Number.isSafeInteger(total)
    )
      return null
    cart.set(key, { url: key, title: offer.title, quantity: total })
  }
  return Array.from(cart.values())
}

export const specLine = (name: string, quantity: number) =>
  name.replace(/[\r\n\t]+/g, ' ').trim() + '\t' + quantity

export const partNumber = (title: string) =>
  title.split(/,\s+|\s+[|–—]\s+/)[0].trim()

let sequence = 0
export function extensionRequest<T>(
  action: 'cart' | 'search',
  items: unknown[]
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const cleanup = () => {
      window.removeEventListener('bom-chipdip-result', receive)
      clearTimeout(timer)
    }
    const receive = (event: CustomEvent) => {
      if (event.detail.id !== id) return
      cleanup()
      if (event.detail.error) reject(new Error(event.detail.error))
      else resolve(event.detail.results)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(
        new Error('Расширение не ответило. Проверьте корзину перед повтором.')
      )
    }, 300000)
    window.addEventListener('bom-chipdip-result', receive)
    window.dispatchEvent(
      new CustomEvent('bom-chipdip', { detail: { id, action, items } })
    )
  })
}

export async function lookup(
  part: Part,
  offers: Offer[],
  signal: AbortSignal
): Promise<Lookup> {
  const response = await fetch('./chipdip', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: part.name, query: part.query, offers }),
    signal
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || 'Ошибка поиска.')
  return data
}
