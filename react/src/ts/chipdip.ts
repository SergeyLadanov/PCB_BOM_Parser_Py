export const AI_STATUS_URL = './ai/status'
export const AI_VERIFY_URL = './ai/verify'
export const AI_LOOKUP_URL = './ai/lookup'

export const STORES = [
  'chipdip',
  'elitan',
  'platan',
  'promelec',
  'dko_electronshik'
] as const

export type Store = (typeof STORES)[number]

export const STORE_LABELS: Record<Store, string> = {
  chipdip: 'Чип и Дип',
  elitan: 'Элитан',
  platan: 'Платан',
  promelec: 'Промэлектроника',
  dko_electronshik: 'Электронщик'
}

const STORE_SEARCH_URLS: Record<Store, string> = {
  chipdip: 'https://www.chipdip.ru/search?searchtext=',
  elitan: 'https://www.elitan.ru/price/index.php?find=',
  platan: 'https://www.platan.ru/cgi-bin/qwery_i.pl?code=',
  promelec: 'https://www.promelec.ru/search/?query=',
  dko_electronshik: 'https://www.electronshik.ru/search?query='
}

// Platan's CGI reads Windows-1251. TextEncoder supports only UTF-8, so
// reverse the browser's single-byte decoding table for non-ASCII characters.
const platanChars = new TextDecoder('windows-1251').decode(
  Uint8Array.from({ length: 128 }, (_, i) => i + 128)
)

function encodePlatanTitle(title: string) {
  return Array.from(title, char => {
    if (char.charCodeAt(0) < 128) return encodeURIComponent(char)
    const index = platanChars.indexOf(char)
    return index < 0 ? '%20' : '%' + (index + 128).toString(16).toUpperCase()
  }).join('')
}

export function storeSearchUrl(store: Store, title: string) {
  const query =
    store === 'platan' ? encodePlatanTitle(title) : encodeURIComponent(title)
  return STORE_SEARCH_URLS[store] + query
}

export function emptyStoreMap<T>(create: () => T): Record<Store, T> {
  return STORES.reduce(
    (map, store) => ({ ...map, [store]: create() }),
    {} as Record<Store, T>
  )
}

export interface Offer {
  id?: number
  title: string
  url: string
  info: string
  mpn?: string | null
  price?: number | null
  price_from?: boolean
  verified?: boolean
  access_limited?: boolean
  aggregate?: boolean
  lot_id?: string
  match?: Match
  status?: 'unchecked' | 'unknown' | 'order' | 'in_stock' | 'short'
  available?: number | null
  required?: number
  stock?: string | null
  delivery?: string | null
  min_lot?: number | null
  step?: number | null
}

export type Match = 'exact' | 'unknown'

export interface Lookup {
  store?: string
  offers: Offer[]
  stale?: boolean
  suggested?: string | null
  assessment_failed?: boolean
  web_search_failed?: boolean
  recommended?: string | null
  match?: Match
  reason?: string
  api_calls?: number
  cached?: boolean
  manual_titles?: string[]
  catalog_search?: string
  answerError?: string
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
  elitanQuery?: string
  quantity: number
}

export const MATCH_LABELS: Record<Match, string> = {
  exact: 'точное совпадение',
  unknown: 'не определено'
}

export const groupParts = (parts: Part[], store?: Store) => {
  const groups = new Map<string, Part[]>()
  for (const part of parts) {
    const key = JSON.stringify([
      part.name.trim(),
      part.query,
      store === 'elitan' ? part.elitanQuery : null
    ])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(part)
  }
  return Array.from(groups.values())
}

// A quote covers the combined quantity, even if only one duplicate was edited.
export function invalidateQuantities(
  previous: Part[],
  parts: Part[],
  results: Record<Store, Record<number, Lookup>>,
  selected: Record<Store, Record<number, Offer>>
) {
  const quantities = new Map(parts.map(p => [p.id, p.quantity]))
  const next = { ...results }
  for (const store of STORES) {
    const rows = { ...results[store] }
    for (const group of groupParts(previous, store)) {
      if (group.every(p => (quantities.get(p.id) ?? 0) === p.quantity)) continue
      for (const { id } of group) {
        if (!quantities.has(id)) delete rows[id]
        else if (rows[id] || selected[store][id])
          rows[id] = { offers: [], stale: true }
      }
    }
    next[store] = rows
  }
  return next
}

export function lookupError(result?: Lookup) {
  if (result?.assessment_failed) return 'Не удалось получить оценку ИИ'
  if (result?.web_search_failed)
    return 'Не удалось выполнить дополнительный веб-поиск'
  return result?.answerError
}

export function hasConfirmedStock(offer?: Offer) {
  return (
    !!offer?.verified &&
    !offer.aggregate &&
    offer.status === 'in_stock' &&
    offer.available != null
  )
}

// Round stock down to the largest purchasable lot before combining quotes.
function orderLimit(offer: Offer) {
  const available = offer.available ?? Number.MAX_SAFE_INTEGER
  const min = offer.min_lot ?? 1
  const step = offer.step ?? 1
  if (available < min || step <= 0) return 0
  return min + Math.floor((available - min) / step) * step
}

// Only use an explicit AI pick. Other search hits require manual review.
export function advisedOffers(
  parts: Part[],
  results: Record<number, Lookup>,
  selected: Record<number, Offer>,
  mode: 'exact' | 'suggested' = 'exact'
): Record<number, Offer> {
  const next = { ...selected }
  const totals = new Map<string, { quantity: number; limit: number }>()
  const combined = (offer: Offer, quantity: number) => {
    const previous = totals.get(offer.url)
    return {
      quantity: (previous?.quantity ?? 0) + quantity,
      limit: Math.min(previous?.limit ?? Infinity, orderLimit(offer))
    }
  }
  for (const { id, quantity } of parts) {
    const chosen = selected[id]
    if (!chosen) continue
    const current = results[id]?.offers.find(item => item.url === chosen.url)
    totals.set(chosen.url, combined(current ?? chosen, quantity))
  }
  for (const part of parts) {
    if (part.quantity <= 0 || next[part.id]) continue
    const result = results[part.id]
    if (!result || result.stale || lookupError(result)) continue
    const url = result.recommended ?? result.suggested
    if (!url) continue
    const offer = result.offers.find(item => item.url === url)
    if (!offer || offer.status === 'short' || offer.status === 'order') continue
    const exact =
      result.recommended === url &&
      result.match === 'exact' &&
      hasConfirmedStock(offer)
    if (exact !== (mode === 'exact')) continue

    const total = combined(offer, part.quantity)
    if (!Number.isSafeInteger(total.quantity) || total.quantity > total.limit)
      continue
    next[part.id] = offer
    totals.set(url, total)
  }
  return next
}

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

export async function lookup(
  part: Part,
  refresh: boolean,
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
      catalog_term:
        store === 'elitan' ? part.elitanQuery || undefined : undefined,
      quantity: part.quantity,
      refresh
    }),
    signal
  })
  const data = await response.json().catch(() => ({}))
  if (Number.isSafeInteger(data.api_calls) && data.api_calls >= 0)
    onCalls?.(data.api_calls)
  // Only explicitly row-specific failures may leave the queue running.
  if (response.status === 400 && data.code === 'invalid_part') {
    return { offers: [], answerError: data.error || 'Проверьте данные строки.' }
  }
  if (response.status === 502 && data.code === 'invalid_answer') {
    return { offers: [], answerError: data.error || 'ИИ не вернул результат.' }
  }
  if (!response.ok) {
    throw new Error(
      errorMessage(response.status, data.error || 'Ошибка поиска.')
    )
  }
  return data as Lookup
}

export interface SearchJob {
  store: Store
  group: Part[]
}

// Every row in a job shares the same Lookup, including on a retryable error.
// Keep separate single-row searches independent even for identical parts.
export function retryGroup(
  parts: Part[],
  part: Part,
  results: Record<number, Lookup>
) {
  const result = results[part.id]
  if (!result) return [part]
  return parts.filter(p => p.quantity > 0 && results[p.id] === result)
}

export function searchQueue(
  parts: Part[],
  stores: Store[],
  results: Record<Store, Record<number, Lookup>>,
  selected: Record<Store, Record<number, Offer>>
): SearchJob[] {
  const queue: SearchJob[] = []
  for (const rows of groupParts(parts.filter(p => p.quantity > 0))) {
    for (const store of stores) {
      const pending = rows.filter(p => {
        const result = results[store][p.id]
        return result?.stale || (!result && !selected[store][p.id])
      })
      for (const group of groupParts(pending, store))
        queue.push({ store, group })
    }
  }
  return queue
}

export async function runSearchQueue(
  queue: SearchJob[],
  controller: AbortController,
  search: (job: SearchJob) => Promise<void>
) {
  // Duplicate rows can share a request in one store but differ in another.
  const rows = new Map<number, number[]>()
  queue.forEach((job, index) => {
    for (const { id } of job.group) {
      if (!rows.has(id)) rows.set(id, [])
      rows.get(id).push(index)
    }
  })
  const unique = new Map<string, number[]>()
  for (const jobs of rows.values()) unique.set(jobs.join(','), jobs)
  const pending = Array.from(unique.values())
  let next = 0
  const started = new Map<number, Promise<void>>()
  async function run(job: SearchJob) {
    try {
      await search(job)
    } catch (error) {
      controller.abort()
      throw error
    }
  }
  async function worker() {
    while (!controller.signal.aborted && next < pending.length) {
      const row = pending[next++]
      await Promise.all(
        row.map(index => {
          if (!started.has(index)) started.set(index, run(queue[index]))
          return started.get(index)
        })
      )
    }
  }
  await Promise.all(Array.from({ length: Math.min(5, unique.size) }, worker))
}
