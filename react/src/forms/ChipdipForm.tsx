import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  advisedOffers,
  AiStatus,
  aiStatus,
  emptyStoreMap,
  invalidateQuantities,
  retryGroup,
  searchQueue,
  runSearchQueue,
  STORE_LABELS,
  STORES,
  Store,
  SearchJob,
  lookup,
  lookupError,
  Lookup,
  Offer,
  Part
} from '../ts/chipdip'
import { AuthStorage, subscribeAuth } from '../ts/auth'
import { StorageSettings } from '../ts/StorageSettings'

import ChipdipCell, { AiSummary } from './ChipdipCell'

export type RenderAi = (
  index: number,
  onVisit: () => void
) => {
  cell: React.ReactNode
  details: React.ReactNode
}

interface Props {
  parts: Part[]
  selections: Record<Store, Record<number, Offer>>
  setSelection: (store: Store, value: Record<number, Offer>) => void
}

interface SearchProps extends Props {
  saveAiSearch: boolean
  children: (render?: RenderAi) => React.ReactNode
}

const stores = STORES
const labels = STORE_LABELS
const emptyResults = emptyStoreMap<Record<number, Lookup>>(() => ({}))
const initial = { done: 0, total: 0, failed: 0, calls: 0, cached: 0, found: 0 }

function Spinner() {
  return (
    <span
      aria-hidden="true"
      className="spinner-border spinner-border-sm text-primary me-2"
    />
  )
}

export default function ChipdipForm({
  parts,
  selections,
  setSelection,
  saveAiSearch,
  children
}: SearchProps) {
  const [status, setStatus] = useState<AiStatus | null>(null)
  const storage = useMemo(() => new StorageSettings(), [])
  const [defaults] = useState(() => storage.AiSearch)
  const [checked, setChecked] = useState(defaults.checked)
  const [visible, setVisible] = useState(defaults.visible)
  const [autoExpand, setAutoExpand] = useState(defaults.autoExpand)
  useEffect(() => {
    if (saveAiSearch) storage.AiSearch = { checked, visible, autoExpand }
  }, [storage, saveAiSearch, checked, visible, autoExpand])
  const [rowOverrides, setRowOverrides] = useState(new Map<number, boolean>())
  const [results, setResults] =
    useState<Record<Store, Record<number, Lookup>>>(emptyResults)
  const [notice, setNotice] = useState('')
  const [stats, setStats] = useState(initial)
  const [active, setActive] = useState<Map<number, Store[]> | null>(null)
  const [queued, setQueued] = useState(new Set<number>())
  const controller = useRef<AbortController>()
  const auth = useMemo(() => new AuthStorage(), [])
  const hasParts = parts.length > 0
  const previousParts = useRef(parts)
  const tableKey = JSON.stringify(parts.map(p => [p.id, p.quantity]))
  useEffect(() => {
    if (hasParts)
      aiStatus()
        .then(setStatus)
        .catch(() => setStatus(null))
  }, [hasParts])

  const stop = () => {
    controller.current?.abort()
    controller.current = undefined
    setActive(null)
    setQueued(new Set())
    setNotice('Поиск остановлен')
  }
  useEffect(() => {
    if (controller.current) stop()
    else setNotice('')
    const previous = previousParts.current
    previousParts.current = parts
    if (previous !== parts) {
      setResults(prev =>
        invalidateQuantities(previous, parts, prev, selections)
      )
      setStats(initial)
    }
  }, [tableKey])
  useEffect(() => {
    const unsubscribe = subscribeAuth(() => {
      stop()
      setResults(emptyResults)
      setAutoExpand(storage.AiSearch.autoExpand)
      setRowOverrides(new Map())
      setStats(initial)
      setNotice('')
    })
    return () => {
      unsubscribe()
      controller.current?.abort()
    }
  }, [storage])
  const choices = selections
  const setters = stores.reduce(
    (map, store) => ({
      ...map,
      [store]: (value: Record<number, Offer>) => setSelection(store, value)
    }),
    {} as Record<Store, (value: Record<number, Offer>) => void>
  )
  const keyMode = auth.ApiKey
    ? 'браузера'
    : status?.server_configured
      ? 'сервера'
      : null
  const supported = (store: Store) =>
    status?.enabled && status.stores.includes(store)
  const enabled = stores.filter(
    store => supported(store) && checked[store] && keyMode
  )
  const pending = active ? [] : searchQueue(parts, enabled, results, choices)
  const busy = !!active
  const toggleAll = () => {
    if (!autoExpand) setVisible(true)
    setAutoExpand(!autoExpand)
    setRowOverrides(new Map())
  }

  const search = async (queue: SearchJob[], refresh = false) => {
    if (controller.current || !queue.length) return
    const task = new AbortController()
    const headers = auth.Headers()
    controller.current = task
    // A row is complete once its last requested store has replied.
    const remaining = new Map<number, number>()
    for (const job of queue)
      for (const { id } of job.group)
        remaining.set(id, (remaining.get(id) || 0) + 1)
    const running = new Map<number, Store[]>()
    setQueued(new Set(remaining.keys()))
    const found = new Set<number>()
    setVisible(true)
    setStats({ ...initial, total: remaining.size })
    setNotice('')
    try {
      await runSearchQueue(queue, task, async job => {
        const { store, group } = job
        for (const { id } of group)
          running.set(id, [...(running.get(id) || []), store])
        setActive(new Map(running))
        const result = await lookup(
          {
            ...group[0],
            quantity: group.reduce((n, p) => n + p.quantity, 0)
          },
          refresh,
          task.signal,
          headers,
          store,
          count => {
            if (!task.signal.aborted)
              setStats(s => ({ ...s, calls: s.calls + count }))
          }
        )
        if (task.signal.aborted) return
        setResults(prev => {
          const next = { ...prev[store] }
          group.forEach(p => {
            next[p.id] = result
          })
          return { ...prev, [store]: next }
        })
        if (result.offers.length) group.forEach(p => found.add(p.id))
        const completed = group.filter(({ id }) => {
          const others = running.get(id).filter(s => s !== store)
          if (others.length) running.set(id, others)
          else running.delete(id)
          const left = remaining.get(id) - 1
          if (left) remaining.set(id, left)
          else remaining.delete(id)
          return !left
        })
        setActive(new Map(running))
        setQueued(new Set(remaining.keys()))
        const matches = completed.filter(p => found.has(p.id)).length
        setStats(s => ({
          ...s,
          done: s.done + completed.length,
          found: s.found + matches,
          cached: s.cached + Number(!!result.cached),
          failed: s.failed + Number(!!lookupError(result))
        }))
      })
      if (!task.signal.aborted) setNotice('Поиск завершён')
    } catch (error) {
      if (controller.current === task) setNotice((error as Error).message)
    } finally {
      if (controller.current === task) {
        controller.current = undefined
        setActive(null)
        setQueued(new Set())
      }
    }
  }

  const renderAi: RenderAi = (index, onVisit) => {
    const part = parts[index]
    const id = part.id
    const current = active?.get(id)
    const refresh = (store: Store) => {
      const jobs = results[store][id]?.stale
        ? pending.filter(
            job => job.store === store && job.group.some(p => p.id === id)
          )
        : [{ store, group: retryGroup(parts, part, results[store]) }]
      return search(jobs, true)
    }
    const missing = enabled.filter(
      store => !results[store][id] && !choices[store][id]
    )
    const entries = stores
      .map(store => ({
        store,
        result: results[store][id],
        chosen: choices[store][id]
      }))
      .filter(({ result, chosen }) => result || chosen)
    const hasCards = entries.some(
      ({ result, chosen }) => result?.offers.length || chosen
    )
    const open =
      entries.length > 0 && (rowOverrides.get(id) ?? (autoExpand && hasCards))
    const toggle = () => {
      setRowOverrides(previous => new Map(previous).set(id, !open))
    }
    return {
      details: open && (
        <div className="ai-results">
          {entries.map(({ store, result, chosen }) => (
            <div key={store} className="bg-body border rounded p-3">
              <strong className="d-block mb-2">{labels[store]}</strong>
              <ChipdipCell
                store={store}
                part={part}
                result={result}
                chosen={chosen}
                busy={busy}
                onVisit={onVisit}
                onSearch={
                  enabled.includes(store) && part.quantity > 0
                    ? () => refresh(store)
                    : undefined
                }
                onSelect={offer => {
                  const next = { ...choices[store] }
                  if (offer) next[id] = offer
                  else delete next[id]
                  setters[store](next)
                }}
              />
            </div>
          ))}
        </div>
      ),
      cell: (
        <div className="d-flex flex-column align-items-start gap-1">
          {entries.length > 0 && (
            <AiSummary entries={entries} expanded={open} onToggle={toggle} />
          )}
          {current ? (
            <span
              className="small"
              title={current.map(store => labels[store]).join(', ')}
            >
              <Spinner />
              Поиск… ({current.length})
            </span>
          ) : queued.has(id) ? (
            <span className="small text-body-secondary text-nowrap">
              В очереди
            </span>
          ) : (
            part.quantity > 0 &&
            (!entries.length || missing.length > 0) && (
              <button
                type="button"
                className="btn btn-sm btn-outline-primary"
                disabled={busy || !missing.length}
                title={
                  missing.map(s => labels[s]).join(', ') ||
                  'Проверьте настройки поиска ИИ'
                }
                onClick={() =>
                  search(searchQueue([part], missing, results, choices))
                }
              >
                Найти
              </button>
            )
          )}
        </div>
      )
    }
  }
  return (
    <>
      {hasParts && (
        <details className="border rounded p-3 my-3">
          <summary className="fw-semibold">
            Поиск через ИИ
            {stats.total > 0 && (
              <span className="ms-3 small fw-normal" role="status">
                {busy && <Spinner />}Обработано строк {stats.done} из{' '}
                {stats.total} · с карточками {stats.found}
                {stats.failed > 0 && ' · ошибок поиска ' + stats.failed}
              </span>
            )}
          </summary>
          <div className="d-flex flex-wrap gap-3 my-3">
            {stores.map(store => (
              <label key={store}>
                <input
                  type="checkbox"
                  className="form-check-input me-2"
                  checked={!!supported(store) && checked[store]}
                  disabled={busy || !supported(store)}
                  onChange={e =>
                    setChecked({ ...checked, [store]: e.target.checked })
                  }
                />
                {labels[store]}
                {!supported(store) && ' (недоступно)'}
              </label>
            ))}
            <label className="ms-auto">
              <input
                type="checkbox"
                className="form-check-input me-2"
                checked={visible}
                disabled={busy}
                onChange={e => setVisible(e.target.checked)}
              />
              Отображать колонку ИИ
            </label>
          </div>
          <div className="small mb-2">
            {!status
              ? 'Статус ИИ недоступен. Проверьте связь с сервером.'
              : !status.enabled
                ? 'ИИ-подбор отключён на сервере.'
                : !keyMode
                  ? 'Введите API-ключ и каталог в меню «Войти» или задайте ключ на сервере.'
                  : !enabled.length
                    ? 'Выберите магазин для поиска.'
                    : 'В Yandex AI Studio передаются наименование, параметры и количество. Для оценки позиций Элитана и Электронщика передаются названия и описания из каталога. Модель и веб-поиск могут тарифицироваться отдельно. Проверьте цены и наличие по ссылкам.'}
          </div>
          <div className="d-flex flex-wrap gap-2 align-items-center">
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={!pending.length}
              onClick={() => search(pending)}
            >
              Начать поиск
            </button>
            <button
              type="button"
              className="btn btn-sm btn-outline-danger"
              disabled={!busy}
              onClick={stop}
            >
              Остановить поиск
            </button>
            <span className="small" role="status">
              {busy ? 'Идёт поиск…' : notice}
            </span>
            {!busy && enabled.length > 0 && (
              <span className="small text-body-secondary">
                {pending.length
                  ? 'Осталось запросов к магазинам: ' + pending.length
                  : 'Нет новых позиций'}
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary ms-auto"
              onClick={toggleAll}
              title={
                autoExpand
                  ? 'Свернуть строки и отключить автоматическое раскрытие'
                  : 'Раскрыть найденные карточки и автоматически открывать новые'
              }
            >
              {autoExpand ? 'Скрыть все карточки' : 'Открыть все карточки'}
            </button>
          </div>
          {busy && (
            <div className="progress my-2" style={{ height: 6 }}>
              <div
                className="progress-bar progress-bar-striped progress-bar-animated"
                style={{ width: (100 * stats.done) / stats.total + '%' }}
              />
            </div>
          )}
          {status && (
            <div className="small text-body-secondary my-2 text-break">
              Модель: {status.model} · Ключ: {keyMode || 'не настроен'} ·
              Запросов к модели: {stats.calls} · Из кэша: {stats.cached}
            </div>
          )}
          {!busy &&
            stores.map(store => {
              const advised = advisedOffers(
                parts,
                results[store],
                choices[store]
              )
              const count = parts.filter(
                p => advised[p.id] && !choices[store][p.id]
              ).length
              return (
                count > 0 && (
                  <button
                    key={store}
                    type="button"
                    className="btn btn-sm btn-outline-primary me-2 mb-2"
                    onClick={() => {
                      if (
                        window.confirm(
                          'Выбрать рекомендации ИИ для ' +
                            count +
                            ' строк? Проверьте карточки и параметры перед корзиной.'
                        )
                      )
                        setters[store](advised)
                    }}
                  >
                    Выбрать совет ИИ · {labels[store]} ({count})
                  </button>
                )
              )
            })}
        </details>
      )}
      {children(visible ? renderAi : undefined)}
    </>
  )
}
