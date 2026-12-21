import React, { useEffect, useRef, useState } from 'react'
import {
  collectCart,
  extensionRequest,
  groupParts,
  lookup,
  Lookup,
  Offer,
  Part,
  partNumber,
  specLine
} from '../ts/chipdip'

interface Props {
  parts: Part[]
  selected: Record<number, Offer>
  setSelected: (value: Record<number, Offer>) => void
}

const limit = 10

export default function ChipdipForm({ parts, selected, setSelected }: Props) {
  const [cloud, setCloud] = useState<boolean | null>(null)
  const [results, setResults] = useState<Record<number, Lookup>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [cartStatus, setCartStatus] = useState<Record<string, string>>({})
  const controller = useRef<AbortController>()
  const extension = document.documentElement.dataset.chipdip === '1'

  useEffect(() => {
    fetch('./chipdip')
      .then(r => r.json())
      .then(data => setCloud(!!data.configured))
      .catch(() => setCloud(false))
    return () => controller.current?.abort()
  }, [])

  const pending = groupParts(
    parts.filter(p => !results[p.id] && p.quantity > 0)
  ).slice(0, limit)
  const cart = collectCart(parts, selected)
  const spec = cart?.length
    ? cart.map(item => specLine(partNumber(item.title), item.quantity))
    : parts.filter(p => p.quantity > 0).map(p => specLine(p.query, p.quantity))
  const text = spec.join('\n')
  const specRef = useRef<HTMLTextAreaElement>(null)

  const search = async (groups: Part[][]) => {
    const task = new AbortController()
    controller.current = task
    setBusy('Поиск в каталоге…')
    setNotice('')
    try {
      const offers = extension
        ? await extensionRequest<Offer[]>(
            'search',
            groups.map(g => g[0].query)
          )
        : undefined
      for (const [index, group] of groups.entries()) {
        if (task.signal.aborted) break
        setBusy('Подбор ' + (index + 1) + ' из ' + groups.length)
        const result = await lookup(group[0], offers?.[index], task.signal)
        setResults(prev => {
          const next = { ...prev }
          group.forEach(p => {
            next[p.id] = result
          })
          return next
        })
        if (result.warning) {
          setNotice(result.warning)
          break
        }
      }
    } catch (err) {
      if (!task.signal.aborted) setNotice((err as Error).message)
    } finally {
      setBusy('')
    }
  }

  const add = async () => {
    setBusy('Добавление в корзину…')
    setNotice('')
    try {
      const statuses = await extensionRequest<string>('cart', cart)
      setCartStatus(prev => ({
        ...prev,
        ...Object.fromEntries(
          cart.map((item, i) => [item.url, statuses[i] || 'Пропущено'])
        )
      }))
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
      <summary className="fw-semibold">Чип и Дип · Подбор и корзина</summary>
      <div className="mt-2 small">
        {extension
          ? 'Поиск через расширение в каталоге магазина. '
          : 'Для прямого добавления товаров установите локальное расширение из папки chipdip-extension (см. README). '}
        {cloud
          ? 'По кнопке поиска наименования и предложения отправляются в Яндекс. Запросы могут быть платными. Проверьте рекомендации YandexGPT перед выбором.'
          : 'Для ИИ-подбора задайте на сервере YANDEX_FOLDER_ID и YANDEX_API_KEY. Доступен импорт спецификации.'}
      </div>
      <div role="status" className="my-2 text-break">
        {busy || notice}
      </div>
      <fieldset disabled={!!busy}>
        {(extension || cloud) && (
          <>
            <button
              className="btn btn-sm btn-primary"
              disabled={!pending.length || cloud === null}
              onClick={() => search(pending)}
            >
              {pending.length
                ? 'Найти карточки (' + pending.length + ')'
                : 'Поиск завершён'}
            </button>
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
                    const result = results[part.id]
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
                          {result?.offers.map(offer => (
                            <div className="mb-1" key={offer.url}>
                              <input
                                className="form-check-input me-2"
                                type="checkbox"
                                checked={selected[part.id]?.url === offer.url}
                                disabled={part.quantity <= 0}
                                aria-label={'Выбрать ' + offer.title}
                                onChange={e => {
                                  setSelected({
                                    ...selected,
                                    [part.id]: e.target.checked
                                      ? offer
                                      : undefined
                                  })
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
                              {result.recommended === offer.url && (
                                <span className="badge text-bg-primary ms-1">
                                  Совет YandexGPT
                                </span>
                              )}
                              <div className="small text-body-secondary ms-4">
                                {offer.info}
                              </div>
                            </div>
                          ))}
                          <button
                            className="btn btn-sm btn-outline-secondary"
                            disabled={!!selected[part.id] || cloud === null}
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
