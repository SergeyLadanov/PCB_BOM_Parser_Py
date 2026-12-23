import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  advisedOffers,
  AiStatus,
  aiStatus,
  collectCart,
  groupParts,
  lookup,
  Lookup,
  Offer,
  Part,
  partNumber,
  specLine
} from '../ts/chipdip'
import { AuthStorage, subscribeAuth } from '../ts/auth'

import ChipdipCell from './ChipdipCell'

export type RenderChipdip = (
  index: number,
  onVisit: () => void
) => React.ReactNode

interface Props {
  children: (renderChipdip?: RenderChipdip) => React.ReactNode
  parts: Part[]
  selected: Record<number, Offer>
  setSelected: (value: Record<number, Offer>) => void
}

const limit = 10

export default function ChipdipForm({
  parts,
  selected,
  setSelected,
  children
}: Props) {
  const [open, setOpen] = useState(false)
  const auth = useMemo(() => new AuthStorage(), [])
  const [status, setStatus] = useState<AiStatus | null>(null)
  const [results, setResults] = useState<Record<number, Lookup>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [calls, setCalls] = useState(0)
  const [cached, setCached] = useState(0)
  const controller = useRef<AbortController>()
  useEffect(() => {
    if (!parts.length) return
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
    !!status?.enabled && status.stores.includes('chipdip') && keyConfigured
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
  const estimatedCalls = keyConfigured ? pending.length : 0

  const search = async (groups: Part[][], refresh = false) => {
    const task = new AbortController()
    const headers = new AuthStorage().Headers()
    controller.current = task
    let failed = 0
    setBusy('Поиск в каталоге…')
    setNotice('')
    try {
      for (const [index, group] of groups.entries()) {
        if (task.signal.aborted) break
        setBusy('Подбор ' + (index + 1) + ' из ' + groups.length)
        const result = await lookup(
          {
            ...group[0],
            quantity: group.reduce((sum, part) => sum + part.quantity, 0)
          },
          refresh,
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
        if (result.answerError) failed += group.length
        if (result.cached) {
          setCached(value => value + 1)
        }
      }
      if (failed && !task.signal.aborted) {
        setNotice(
          'Строк без ответа ИИ — ' +
            failed +
            '. Повторите поиск в этих строках.'
        )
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

  const showColumn =
    (open && available) || parts.some(p => results[p.id] || selected[p.id])
  const renderChipdip: RenderChipdip = (index, onVisit) => {
    const part = parts[index]
    return (
      <ChipdipCell
        part={part}
        result={results[part.id]}
        chosen={selected[part.id]}
        busy={!!busy}
        onVisit={onVisit}
        onSearch={
          available ? () => search([[part]], !!results[part.id]) : undefined
        }
        onSelect={offer => {
          const next = { ...selected }
          if (offer) next[part.id] = offer
          else delete next[part.id]
          setSelected(next)
          setNotice('')
        }}
      />
    )
  }
  return (
    <>
      {parts.length > 0 && (
        <details
          className="border rounded p-3 my-3"
          onToggle={event => setOpen(event.currentTarget.open)}
        >
          <summary className="fw-semibold">
            Самостоятельный поиск ИИ · Чип и Дип
          </summary>
          <div className="mt-2 small">
            {!status
              ? 'Статус ИИ недоступен: проверьте связь с сервером. Поисковые ссылки и экспорт Excel работают.'
              : !status.enabled
                ? 'ИИ-подбор отключён на сервере. Доступны поисковые ссылки и импорт спецификации.'
                : keyConfigured
                  ? 'ИИ сам ищет до трёх вариантов на chipdip.ru. В Yandex AI Studio передаются наименование, параметры и количество. Модель и веб-поиск могут тарифицироваться отдельно. Непроверенные варианты доступны только для ручного выбора.'
                  : 'Введите API-ключ и каталог в меню «Войти» или задайте ключ на сервере. Без ключа доступны поисковые ссылки и импорт спецификации.'}
          </div>
          {status && (
            <div className="small text-body-secondary my-2 text-break">
              Провайдер: Yandex AI Studio · Модель: {status.model} · Ключ:{' '}
              {keyMode} · Запросов к модели: {calls} · из кэша: {cached}
            </div>
          )}
          <div role="status" className="my-2 text-break">
            {busy || notice}
          </div>
          <fieldset disabled={!!busy}>
            {(available || Object.keys(selected).length > 0) && (
              <>
                <p className="small mb-2">
                  Выберите по одной карточке в столбце «Чип и Дип» таблицы для
                  заказа.
                </p>
                <button
                  className="btn btn-sm btn-primary"
                  disabled={!pending.length || !available}
                  onClick={() => search(pending)}
                  title={
                    estimatedCalls
                      ? 'До ' +
                        estimatedCalls +
                        ' запросов к модели без повторов'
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
                      ? 'До ' +
                        estimatedCalls +
                        ' запросов к модели без кэша и повторов'
                      : 'Без ключа платных обращений нет'}
                  </span>
                )}
                {pending.length > 0 && (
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
                        × {item.quantity}
                      </div>
                    ))}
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
                  подберёт предложения по названиям. Проверьте их перед
                  переносом в корзину.
                </div>
              </>
            )}
          </fieldset>
        </details>
      )}
      {children(showColumn ? renderChipdip : undefined)}
    </>
  )
}
