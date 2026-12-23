import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  advisedOffers,
  AiStatus,
  aiStatus,
  collectCart,
  extensionRequest,
  groupParts,
  lookup,
  Lookup,
  MATCH_LABELS,
  Match,
  Offer,
  Part,
  partNumber,
  specLine
} from '../ts/chipdip'
import { AuthStorage, subscribeAuth } from '../ts/auth'

interface Props {
  parts: Part[]
  selected: Record<number, Offer>
  setSelected: (value: Record<number, Offer>) => void
}

const limit = 10

function MatchBadge({ match }: { match?: Match }) {
  if (!match) return null
  const style =
    match === 'exact'
      ? 'text-bg-success'
      : match === 'analog'
        ? 'text-bg-warning'
        : 'text-bg-secondary'
  return (
    <span className={'badge ms-1 ' + style}>ИИ: {MATCH_LABELS[match]}</span>
  )
}

export default function ChipdipForm({ parts, selected, setSelected }: Props) {
  const auth = useMemo(() => new AuthStorage(), [])
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [results, setResults] = useState<Record<number, Lookup>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [cartStatus, setCartStatus] = useState<Record<string, string>>({})
  const [calls, setCalls] = useState(0)
  const [cached, setCached] = useState(0)
  const controller = useRef<AbortController>()
  const extension = document.documentElement.dataset.chipdip === '1'

  useEffect(() => {
    aiStatus()
      .then(setStatus)
      .catch(() => setStatus(null))
    const unsubscribe = subscribeAuth(() => {
      controller.current?.abort()
      setResults({})
      setNotice('')
    })
    return () => {
      unsubscribe()
      controller.current?.abort()
    }
  }, [])

  const keyConfigured = !!auth.ApiKey || !!status?.server_configured
  const available =
    !!status?.enabled &&
    status.stores.includes('chipdip') &&
    (extension || keyConfigured)
  const keyMode = auth.ApiKey
    ? 'браузера'
    : status?.server_configured
      ? 'сервера'
      : 'не настроено'

  const pending = groupParts(
    parts.filter(p => !results[p.id] && !selected[p.id] && p.quantity > 0)
  ).slice(0, limit)
  const cart = collectCart(parts, selected)
  const spec = cart?.length
    ? cart.map(item => specLine(partNumber(item.title), item.quantity))
    : parts.filter(p => p.quantity > 0).map(p => specLine(p.query, p.quantity))
  const text = spec.join('\n')
  const specRef = useRef<HTMLTextAreaElement>(null)
  const advised = advisedOffers(parts, results, selected)
  const advisedCount = parts.filter(
    part => advised[part.id] && !selected[part.id]
  ).length
  const estimatedCalls = keyConfigured
    ? pending.length * (extension ? 1 : 2)
    : 0

  const search = async (groups: Part[][]) => {
    const task = new AbortController()
    const headers = new AuthStorage().Headers()
    controller.current = task
    setBusy('Поиск в каталоге…')
    setNotice('')
    try {
      const offers = extension
        ? await extensionRequest<Offer[]>(
            'search',
            groups.map(g => g[0].query),
            task.signal
          )
        : undefined
      for (const [index, group] of groups.entries()) {
        if (task.signal.aborted) break
        setBusy('Подбор ' + (index + 1) + ' из ' + groups.length)
        const result = await lookup(
          group[0],
          offers?.[index],
          task.signal,
          headers,
          'chipdip',
          count => setCalls(value => value + count)
        )
        if (task.signal.aborted) break
        setResults(prev => {
          const next = { ...prev }
          group.forEach(p => {
            next[p.id] = result
          })
          return next
        })
        if (result.cached) {
          setCached(value => value + 1)
        }
        if (result.warning) {
          setNotice(result.warning)
          break
        }
      }
    } catch (err) {
      if (!task.signal.aborted) setNotice((err as Error).message)
    } finally {
      controller.current = undefined
      setBusy('')
    }
  }

  const selectAdvised = () => {
    if (!advisedCount) return
    if (
      !window.confirm(
        'Выбрать рекомендации ИИ для ' +
          advisedCount +
          ' строк? Проверьте карточки и параметры перед корзиной.'
      )
    )
      return
    setSelected(advised)
    setNotice('Выбраны рекомендации ИИ. Проверьте ссылки в таблице.')
  }

  const add = async () => {
    if (!cart) return
    setBusy('Добавление в корзину…')
    setNotice('')
    try {
      const statuses = await extensionRequest<string>('cart', cart)
      const next = { ...cartStatus }
      cart.forEach((item, i) => {
        next[item.url] = statuses[i] || 'Пропущено'
      })
      setCartStatus(next)
    } catch (err) {
      setNotice((err as Error).message)
    } finally {
      setBusy('')
    }
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setNotice(
        'Список скопирован. Вставьте его в поле «Список» на сайте магазина.'
      )
    } catch {
      specRef.current?.select()
      setNotice('Скопируйте выделенный список вручную.')
    }
  }

  return (
    <details className="border rounded p-3 my-3">
      <summary className="fw-semibold">ИИ-подбор · Чип и Дип</summary>
      <div className="mt-2 small">
        {extension
          ? 'Поиск через расширение в каталоге магазина. '
          : 'Для прямого добавления товаров установите локальное расширение из папки chipdip-extension (см. README). '}
        {!status
          ? 'Статус ИИ недоступен: проверьте связь с сервером. Поисковые ссылки и экспорт Excel работают.'
          : !status.enabled
            ? 'ИИ-подбор отключён на сервере. Доступны поисковые ссылки и импорт спецификации.'
            : keyConfigured
              ? 'Наименование, запрос и предложения отправляются в Yandex AI Studio. Запросы могут быть платными. Проверьте рекомендации перед выбором.'
              : 'Введите API-ключ и каталог в меню «Войти» или задайте ключ на сервере. Без ключа доступны импорт спецификации и подсказки расширения.'}
      </div>
      {status && (
        <div className="small text-body-secondary my-2 text-break">
          Провайдер: Yandex AI Studio · Модель: {status.model} · Ключ: {keyMode}{' '}
          · Вызовов API при подборе: {calls} · из кэша: {cached}
        </div>
      )}
      <div role="status" className="my-2 text-break">
        {busy || notice}
      </div>
      <fieldset disabled={!!busy}>
        {(available || Object.keys(selected).length > 0) && (
          <>
            <button
              className="btn btn-sm btn-primary"
              disabled={!pending.length || !available}
              onClick={() => search(pending)}
              title={
                estimatedCalls
                  ? 'До ' + estimatedCalls + ' обращений без повторов'
                  : undefined
              }
            >
              {pending.length
                ? 'Найти карточки (' + pending.length + ')'
                : 'Поиск завершён'}
            </button>
            {pending.length > 0 && (
              <span className="small text-body-secondary ms-2">
                {estimatedCalls
                  ? 'До ' + estimatedCalls + ' обращений без кэша и повторов'
                  : 'Без ключа платных обращений нет'}
              </span>
            )}
            {!extension && pending.length > 0 && (
              <span className="small text-body-secondary ms-2">
                (лимит 10 групп за раз)
              </span>
            )}
            {advisedCount > 0 && (
              <button
                className="btn btn-sm btn-outline-primary ms-2"
                onClick={selectAdvised}
              >
                Выбрать совет ИИ ({advisedCount})
              </button>
            )}
            <div className="table-responsive">
              <table className="table table-sm align-middle mt-2">
                <thead>
                  <tr>
                    <th>Компонент</th>
                    <th>Шт.</th>
                    <th>Предложения · выберите одно для корзины</th>
                  </tr>
                </thead>
                <tbody>
                  {parts.map(part => {
                    const result: Lookup =
                      results[part.id] ??
                      (selected[part.id]
                        ? { offers: [selected[part.id]] }
                        : undefined)
                    const isRecommended = (offer: Offer) =>
                      result?.recommended === offer.url
                    return (
                      <tr key={part.id}>
                        <td>
                          {part.designator && (
                            <strong>{part.designator} </strong>
                          )}
                          {part.name}
                          <div className="small text-body-secondary">
                            {part.query !== part.name && part.query}
                          </div>
                        </td>
                        <td>{part.quantity}</td>
                        <td>
                          {result?.warning && (
                            <div className="text-warning-emphasis">
                              {result.warning}
                            </div>
                          )}
                          {result && !result.offers.length && (
                            <span>Карточки не найдены. </span>
                          )}
                          {result?.match === 'analog' && (
                            <div className="small text-warning-emphasis">
                              ИИ предлагает аналог: проверьте параметры.
                            </div>
                          )}
                          {result?.offers.map(offer => (
                            <div
                              className={
                                'mb-1' +
                                (isRecommended(offer)
                                  ? ' border-start border-3 border-primary ps-2'
                                  : '')
                              }
                              key={offer.url}
                            >
                              <input
                                className="form-check-input me-2"
                                type="checkbox"
                                checked={selected[part.id]?.url === offer.url}
                                disabled={part.quantity <= 0}
                                aria-label={'Выбрать ' + offer.title}
                                onChange={e => {
                                  const next = { ...selected }
                                  if (e.target.checked) {
                                    next[part.id] = offer
                                  } else {
                                    delete next[part.id]
                                  }
                                  setSelected(next)
                                  setNotice('')
                                }}
                              />
                              <a
                                href={offer.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {offer.title}
                              </a>
                              {isRecommended(offer) && (
                                <span className="badge text-bg-primary ms-1">
                                  Совет ИИ
                                </span>
                              )}
                              {isRecommended(offer) && (
                                <MatchBadge match={result?.match} />
                              )}
                              <div className="small text-body-secondary ms-4">
                                {offer.info}
                                {offer.mpn && <> · арт. {offer.mpn}</>}
                                {offer.price != null && <> · {offer.price} ₽</>}
                                {offer.stock && <> · {offer.stock}</>}
                                {offer.delivery && (
                                  <> · срок {offer.delivery}</>
                                )}
                                {offer.min_lot != null && (
                                  <> · партия от {offer.min_lot}</>
                                )}
                                {offer.step != null && offer.step > 1 && (
                                  <> · кратность {offer.step}</>
                                )}
                              </div>
                            </div>
                          ))}
                          {result?.reason && (
                            <div className="small text-body-secondary">
                              Совет ИИ: {result.reason}
                            </div>
                          )}
                          <button
                            className="btn btn-sm btn-outline-secondary"
                            disabled={!available || !!selected[part.id]}
                            onClick={() => search([[part]])}
                          >
                            {result ? 'Повторить' : 'Найти'}
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </>
        )}
        {!cart ? (
          <div role="alert">Проверьте итоговые количества.</div>
        ) : (
          <>
            {cart.length > 0 && (
              <>
                <strong>Выбрано предложений — {cart.length}</strong>
                {cart.map(item => (
                  <div key={item.url}>
                    <a href={item.url} target="_blank" rel="noreferrer">
                      {item.title}
                    </a>{' '}
                    × {item.quantity} {cartStatus[item.url]}
                  </div>
                ))}
                {extension && (
                  <button
                    className="btn btn-primary btn-sm my-2"
                    disabled={
                      cart.length > limit ||
                      cart.some(
                        item =>
                          cartStatus[item.url] &&
                          cartStatus[item.url] !== 'Пропущено'
                      )
                    }
                    onClick={add}
                  >
                    Добавить в корзину «Чип и Дип»
                  </button>
                )}
                {cart.length > limit && extension && (
                  <div>Добавляйте до {limit} предложений за раз.</div>
                )}
                {cart.some(item => cartStatus[item.url]) && (
                  <div>
                    Сверьте количество в{' '}
                    <a
                      href="https://www.chipdip.ru/cart"
                      target="_blank"
                      rel="noreferrer"
                    >
                      корзине магазина
                    </a>
                    . Снимите отметки с обработанных строк перед следующей
                    отправкой.
                  </div>
                )}
              </>
            )}
            <label className="form-label mt-2 d-block">
              {cart.length
                ? 'Спецификация по выбранным карточкам'
                : 'Спецификация по всем строкам'}
              <textarea
                className="form-control mt-1"
                ref={specRef}
                value={text}
                rows={Math.min(5, spec.length || 1)}
                readOnly
              />
            </label>
            <button
              className="btn btn-sm btn-outline-primary me-2"
              disabled={!text}
              onClick={copy}
            >
              Скопировать
            </button>
            <a
              href="https://www.chipdip.ru/specs/load"
              target="_blank"
              rel="noreferrer"
            >
              Открыть импорт в магазине
            </a>
            <div className="small text-body-secondary">
              Вставьте список в форму и нажмите «Импорт». Магазин заново
              подберёт предложения по названиям. Проверьте их перед переносом в
              корзину.
            </div>
          </>
        )}
      </fieldset>
    </details>
  )
}
