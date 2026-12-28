import React from 'react'
import {
  Lookup,
  MATCH_LABELS,
  Match,
  Offer,
  Part,
  Store,
  storeSearchUrl
} from '../ts/chipdip'

function MatchBadge({ match }: { match?: Match }) {
  if (!match) return null
  const style = match === 'exact' ? 'text-bg-success' : 'text-bg-secondary'
  return (
    <span className={'badge ms-1 ' + style}>ИИ: {MATCH_LABELS[match]}</span>
  )
}

interface Props {
  store: Store
  part: Part
  result?: Lookup
  chosen?: Offer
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
  const offers = result?.offers ?? []
  const recommended = offers.find(o => o.url === result?.recommended)
  const suggested = offers.find(o => o.url === result?.suggested)
  // Keep the chosen URL for export, but only show terms from the latest lookup.
  const updated = chosen && offers.find(o => o.url === chosen.url)
  const primary = chosen
    ? (updated ?? { url: chosen.url, title: chosen.title, info: '' })
    : (recommended ?? suggested)
  const extraSuggestion =
    elitan && suggested?.url !== primary?.url ? suggested : undefined
  const others = offers.filter(
    o => o.url !== primary?.url && o.url !== extraSuggestion?.url
  )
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
      <a href={offer.url} target="_blank" rel="noreferrer" onClick={onVisit}>
        {offer.title}
      </a>
      {offer.url === recommended?.url &&
        (result?.match ? (
          <MatchBadge match={result?.match} />
        ) : (
          <span className="badge text-bg-primary ms-1">Совет ИИ</span>
        ))}
      {offer.url === suggested?.url && (
        <span className="badge text-bg-secondary ms-1">
          Подходит по мнению ИИ
        </span>
      )}
      <div className="text-body-secondary">
        {offer.verified === false && (
          <div className="text-warning-emphasis">
            {elitan
              ? 'Из прайса · наличие не проверено'
              : 'Не проверено · данные веб-поиска'}
          </div>
        )}
        {offer.status === 'unknown' && <div>Наличие неизвестно</div>}
        {offer.status === 'short' && (
          <div className="text-danger">
            Недостаточно · нужно {offer.required} шт.
          </div>
        )}
        {offer.status === 'in_stock' && offer.available == null && (
          <div>Количество неизвестно · ручной выбор</div>
        )}
        {offer.status === 'in_stock' && offer.available != null && (
          <div className="text-success">
            Карточка проверена · достаточно для {offer.required} шт.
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
    <div
      className="small text-break"
      style={{ minWidth: '13rem', maxWidth: '22rem' }}
    >
      {result?.answerError && (
        <div className="text-warning-emphasis">{result.answerError}</div>
      )}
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
        !result.answerError &&
        !offers.length &&
        !result.manual_titles?.length && <div>Карточки не найдены</div>}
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
      {elitan && result && offers.length > 0 && !suggested && !recommended && (
        <div className="text-warning-emphasis">
          {result.assessment_failed
            ? 'Не удалось получить оценку ИИ'
            : 'ИИ не подтвердил совпадение'}
        </div>
      )}
      {primary && renderOffer(primary)}
      {extraSuggestion && renderOffer(extraSuggestion)}
      {elitan && !primary && others.map(renderOffer)}
      {result && !result.stale && (
        <details>
          <summary className="text-primary-emphasis">
            Подробнее
            {(!elitan || primary) &&
              others.length > 0 &&
              ' · ещё ' + others.length}
          </summary>
          {primary?.info && primary.info !== result.reason && (
            <div>{primary.info}</div>
          )}
          {result.reason && (
            <div className="my-1">
              {(!elitan || suggested) && 'Мнение ИИ — '}
              {result.reason}
            </div>
          )}
          {(!elitan || primary) && others.map(renderOffer)}
          <div className="text-body-secondary">Запрос — {part.query}</div>
          {onSearch && !chosen && !result.answerError && (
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
      {(result?.stale || result?.answerError || (chosen && !updated)) &&
        onSearch && (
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
