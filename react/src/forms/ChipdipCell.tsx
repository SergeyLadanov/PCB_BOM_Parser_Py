import React from 'react'
import {
  advisedOffers,
  hasConfirmedStock,
  Lookup,
  lookupError,
  MATCH_LABELS,
  Match,
  Offer,
  Part,
  Store,
  STORE_LABELS,
  storeSearchUrl
} from '../ts/chipdip'

interface StoreResult {
  store: Store
  result?: Lookup
  chosen?: Offer
}

export function BulkSelection({
  store,
  parts,
  results,
  selected,
  onSelect
}: {
  store: Store
  parts: Part[]
  results: Record<number, Lookup>
  selected: Record<number, Offer>
  onSelect: (value: Record<number, Offer>) => void
}) {
  const name = STORE_LABELS[store]
  const renderButton = (mode: 'exact' | 'suggested') => {
    const advised = advisedOffers(parts, results, selected, mode)
    const count = parts.filter(p => advised[p.id] && !selected[p.id]).length
    if (!count) return null
    const exact = mode === 'exact'
    const label = exact
      ? 'Отметить точные совпадения'
      : 'Отметить рекомендации ИИ'
    const message = exact
      ? 'Наличие подтверждено. Проверьте параметры перед заказом.'
      : 'Параметры или наличие могут быть не подтверждены. Проверьте выбранные карточки перед заказом.'
    return (
      <button
        type="button"
        className={`btn btn-sm ${exact ? 'btn-outline-primary' : 'btn-outline-secondary'}`}
        title={message}
        onClick={() => {
          if (window.confirm(`${name} · ${label} (${count})?\n${message}`))
            onSelect(advised)
        }}
      >
        {label} ({count})
      </button>
    )
  }
  const exact = renderButton('exact')
  const suggested = renderButton('suggested')
  if (!exact && !suggested) return null
  return (
    <div
      className="d-flex flex-wrap align-items-center gap-2 mt-2"
      role="group"
      aria-label={name}
    >
      <span className="small fw-semibold">{name}</span>
      {exact}
      {suggested}
    </div>
  )
}

export function AiSummary({
  entries,
  expanded,
  onToggle
}: {
  entries: StoreResult[]
  expanded: boolean
  onToggle: () => void
}) {
  const count = entries.reduce(
    (sum, { result }) => sum + (result?.offers.length ?? 0),
    0
  )
  const selected = entries.filter(entry => entry.chosen).length
  const stale = entries.some(({ result }) => result?.stale)
  const failed = entries.some(({ result }) => lookupError(result))
  const unconfirmed = entries.some(({ result, chosen }) => {
    if (!chosen) return false
    const current = result?.offers.find(offer => offer.url === chosen.url)
    return (
      !hasConfirmedStock(current) ||
      result?.suggested === chosen.url ||
      (result?.recommended === chosen.url && result.match !== 'exact')
    )
  })
  const manual = entries.some(
    ({ result }) => result?.manual_titles?.length || result?.catalog_search
  )
  const exact = entries.some(
    ({ result }) => result?.recommended && result.match === 'exact'
  )
  const suggested = entries.some(
    ({ result }) => result?.suggested || result?.recommended
  )

  return (
    <div className="small">
      <button
        type="button"
        className="btn btn-sm btn-outline-primary ai-summary"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        {count
          ? 'Карточки · ' + count
          : manual
            ? 'Поиск по названию'
            : stale || failed || selected
              ? 'Результаты'
              : 'Нет карточек'}
      </button>
      {selected > 0 && <div className="mt-1">Выбрано: {selected}</div>}
      {stale || failed || unconfirmed ? (
        <div className="mt-1 text-warning-emphasis">
          {stale
            ? 'Обновите условия'
            : failed
              ? 'Ошибка поиска'
              : 'Проверьте выбор'}
        </div>
      ) : !selected && exact ? (
        <div className="mt-1 text-success-emphasis">Точное совпадение</div>
      ) : !selected && suggested ? (
        <div className="mt-1 text-body-secondary">Рекомендация ИИ</div>
      ) : null}
    </div>
  )
}

function MatchBadge({ match }: { match?: Match }) {
  if (!match) return null
  const style = match === 'exact' ? 'text-bg-success' : 'text-bg-secondary'
  return <span className={'badge ' + style}>ИИ: {MATCH_LABELS[match]}</span>
}

interface Props extends StoreResult {
  part: Part
  busy: boolean
  onSearch?: () => void
  onSelect: (offer?: Offer) => void
  onVisit: () => void
}

export default function ChipdipCell({
  store,
  part,
  result,
  chosen,
  busy,
  onSearch,
  onSelect,
  onVisit
}: Props) {
  const elitan = store === 'elitan'
  const error = lookupError(result)
  const offers = result?.offers ?? []
  const recommended = offers.find(o => o.url === result?.recommended)
  const suggested = offers.find(o => o.url === result?.suggested)
  // Keep the chosen URL for export, but only show terms from the latest lookup.
  const updated = chosen && offers.find(o => o.url === chosen.url)
  const primary = chosen
    ? (updated ?? { url: chosen.url, title: chosen.title, info: '' })
    : (recommended ?? suggested)
  const alternative = recommended ?? suggested
  const extraSuggestion =
    elitan && alternative?.url !== primary?.url ? alternative : undefined
  const others = offers.filter(
    o => o.url !== primary?.url && o.url !== extraSuggestion?.url
  )
  const showOthers = !primary && (elitan || !!error)
  const renderOffer = (offer: Offer) => (
    <div key={offer.url} className="form-check my-1">
      <input
        type="checkbox"
        className="form-check-input"
        checked={chosen?.url === offer.url}
        disabled={busy || part.quantity <= 0}
        aria-label={
          'Выбрать ' + offer.title + ' — ' + (part.designator || part.name)
        }
        onChange={event => onSelect(event.target.checked ? offer : undefined)}
      />
      <a
        className="d-block"
        href={offer.url}
        target="_blank"
        rel="noreferrer"
        onClick={onVisit}
      >
        {offer.title}
      </a>
      {offer.url === recommended?.url &&
        (result?.match ? (
          <MatchBadge match={result?.match} />
        ) : (
          <span className="badge text-bg-primary">Совет ИИ</span>
        ))}
      {offer.url === suggested?.url && (
        <span className="badge text-bg-secondary">Подходит по мнению ИИ</span>
      )}
      <div className="text-body-secondary">
        {offer.verified === false && (
          <div className="text-warning-emphasis">
            {elitan
              ? 'Из прайса · наличие не проверено'
              : offer.access_limited
                ? 'Не проверено · магазин ограничил доступ к карточке'
                : 'Не проверено · данные веб-поиска'}
          </div>
        )}
        {offer.status === 'unknown' && <div>Наличие неизвестно</div>}
        {offer.status === 'short' && (
          <div className="text-danger-emphasis">
            {elitan && 'Проверено по прайсу · '}
            Недостаточно · нужно {offer.required} шт.
          </div>
        )}
        {offer.status === 'in_stock' && offer.available == null && (
          <div>Карточка проверена · количество неизвестно</div>
        )}
        {offer.status === 'in_stock' && offer.available != null && (
          <div className="text-success-emphasis">
            {elitan ? 'Проверено по прайсу' : 'Карточка проверена'} ·{' '}
            {offer.aggregate
              ? 'уточните партию и склад'
              : 'достаточно для ' + offer.required + ' шт.'}
          </div>
        )}
        {[
          offer.price != null &&
            (offer.price_from ? 'от ' : '') + offer.price + ' ₽',
          offer.stock,
          offer.mpn && 'арт. ' + offer.mpn,
          offer.delivery && 'срок ' + offer.delivery,
          offer.min_lot != null && 'партия от ' + offer.min_lot,
          offer.step != null && offer.step > 1 && 'кратность ' + offer.step
        ]
          .filter(Boolean)
          .join(' · ')}
      </div>
      {offer !== primary && <div>{offer.info}</div>}
    </div>
  )
  return (
    <div className="small text-break">
      {error && <div className="text-warning-emphasis">{error}</div>}
      {result?.stale ? (
        <div className="text-warning-emphasis">
          Количество изменилось. Обновите условия заказа.
        </div>
      ) : chosen && !updated ? (
        <div className="text-warning-emphasis">
          Условия для выбранной карточки не подтверждены.
        </div>
      ) : null}
      {result &&
        !result.stale &&
        !error &&
        !offers.length &&
        !result.manual_titles?.length && <div>Карточки не найдены</div>}
      {result?.catalog_search && !result.stale && (
        <a
          href={storeSearchUrl(store, result.catalog_search)}
          target="_blank"
          rel="noreferrer"
          onClick={onVisit}
        >
          Поиск только по корпусу и номиналу · {result.catalog_search}
        </a>
      )}
      {!!result?.manual_titles?.length && (
        <div className="text-body-secondary">
          Ссылки не подтверждены. Поиск по названиям от ИИ
          {result.manual_titles.map((title, index) => (
            <div key={index}>
              <a
                href={storeSearchUrl(store, title)}
                target="_blank"
                rel="noreferrer"
                onClick={onVisit}
              >
                {title}
              </a>
            </div>
          ))}
        </div>
      )}
      {!primary && !elitan && offers.length > 0 && (
        <div>Нет рекомендации · выберите вручную</div>
      )}
      {elitan &&
        result &&
        !error &&
        offers.length > 0 &&
        !suggested &&
        !recommended &&
        !offers.some(o => o.match === 'exact') && (
          <div className="text-warning-emphasis">
            ИИ не подтвердил совпадение
          </div>
        )}
      {primary && renderOffer(primary)}
      {extraSuggestion && renderOffer(extraSuggestion)}
      {showOthers && others.map(renderOffer)}
      {result && !result.stale && (
        <details>
          <summary className="text-primary-emphasis">
            Подробнее
            {!showOthers && others.length > 0 && ' · ещё ' + others.length}
          </summary>
          {primary?.info && primary.info !== result.reason && (
            <div>{primary.info}</div>
          )}
          {result.reason && !result.assessment_failed && (
            <div className="my-1">
              {(!elitan || suggested) && 'Мнение ИИ — '}
              {result.reason}
            </div>
          )}
          {!showOthers && others.map(renderOffer)}
          <div className="text-body-secondary">Запрос — {part.query}</div>
          {onSearch && !chosen && !error && (
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary mt-1"
              disabled={busy}
              onClick={onSearch}
            >
              Повторить
            </button>
          )}
        </details>
      )}
      {(result?.stale || error || (chosen && !updated)) && onSearch && (
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          title={part.query}
          disabled={busy}
          onClick={onSearch}
        >
          {result?.stale ? 'Обновить' : 'Повторить'}
        </button>
      )}
    </div>
  )
}
