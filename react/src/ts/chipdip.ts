export const AI_STATUS_URL = './ai/status'
export const AI_VERIFY_URL = './ai/verify'
export const AI_LOOKUP_URL = './ai/lookup'

export interface Offer {
  id?: number
  title: string
  url: string
  info: string
  mpn?: string | null
  price?: number | null
  stock?: string | null
  delivery?: string | null
  min_lot?: number | null
  step?: number | null
}

export type Match = 'exact' | 'analog' | 'unknown'

export interface Lookup {
  store?: string
  offers: Offer[]
  recommended?: string | null
  match?: Match
  reason?: string
  api_calls?: number
  cached?: boolean
  warning?: string | null
}

export interface AiStatus {
  enabled: boolean
  server_configured: boolean
  request_key: boolean
  stores: string[]
  model: string
}

export interface Part {
  id: number
  designator: string
  name: string
  query: string
  quantity: number
}

export const MATCH_LABELS: Record<Match, string> = {
  exact: 'точное совпадение',
  analog: 'аналог',
  unknown: 'не определено'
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

/**
 * Возвращает выбор с добавленными рекомендациями ИИ для всех строк,
 * где пользователь ещё ничего не выбрал.
 */
export function advisedOffers(
  parts: Part[],
  results: Record<number, Lookup>,
  selected: Record<number, Offer>
): Record<number, Offer> {
  const next = { ...selected }
  for (const part of parts) {
    if (part.quantity <= 0 || next[part.id]) continue
    const result = results[part.id]
    if (!result?.recommended) continue
    const offer = result.offers.find(item => item.url === result.recommended)
    if (offer) next[part.id] = offer
  }
  return next
}

export const specLine = (name: string, quantity: number) =>
  name.replace(/[\r\n\t]+/g, ' ').trim() + '\t' + quantity

export const partNumber = (title: string) =>
  title.split(/,\s+|\s+[|–—]\s+/)[0].trim()

function errorMessage(status: number, fallback: string) {
  if (status === 401)
    return 'Проверьте API-ключ, каталог и права доступа. Ключ можно ввести в меню «Войти».'
  if (status === 429) return 'Достигнут лимит запросов ИИ. Попробуйте позже.'
  if (status === 503) return 'ИИ-подбор отключён на сервере.'
  return fallback
}

export async function aiStatus(
  headers: Record<string, string> = {}
): Promise<AiStatus> {
  const response = await fetch(AI_STATUS_URL, { headers })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error('Не удалось получить статус ИИ.')
  return data as AiStatus
}

let sequence = 0
export function extensionRequest<T>(
  action: 'cart' | 'search',
  items: unknown[],
  signal?: AbortSignal
): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const cleanup = () => {
      signal?.removeEventListener('abort', abort)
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
    const abort = () => {
      cleanup()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    if (signal?.aborted) return abort()
    signal?.addEventListener('abort', abort)
    window.addEventListener('bom-chipdip-result', receive)
    window.dispatchEvent(
      new CustomEvent('bom-chipdip', { detail: { id, action, items } })
    )
  })
}

export async function lookup(
  part: Part,
  offers: Offer[] | undefined,
  signal: AbortSignal,
  headers: Record<string, string> = {},
  store = 'chipdip',
  onCalls?: (count: number) => void
): Promise<Lookup> {
  const response = await fetch(AI_LOOKUP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({
      store,
      name: part.name,
      query: part.query,
      offers
    }),
    signal
  })
  const data = await response.json().catch(() => ({}))
  if (Number.isSafeInteger(data.api_calls) && data.api_calls >= 0)
    onCalls?.(data.api_calls)
  if (!response.ok) {
    throw new Error(
      errorMessage(response.status, data.error || 'Ошибка поиска.')
    )
  }
  return data as Lookup
}
