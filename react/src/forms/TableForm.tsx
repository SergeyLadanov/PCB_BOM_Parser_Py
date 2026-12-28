import React, { useEffect, useState } from 'react'
import '../scss/styles.scss'
import '../css/circle_status.css'
import LinkArray, { OrderLink } from '../components/LinkArray'
import {
  EXCEL_COLUMN_KEYS,
  excelCardExport,
  ExcelColumnKey,
  ExcelStoreUrls,
  REQUIRED_EXCEL_COLUMN_KEYS
} from '../ts/api'
import { Offer, Store, STORES, STORE_LABELS } from '../ts/chipdip'
import { StorageSettings } from '../ts/StorageSettings'
import MinimumLotSettingsForm from './MinimumLotSettingsForm'
import { MinimumLotSettings } from '../ts/minimumLots'
import type { RenderAi } from './ChipdipForm'

interface ExcelColumnOption {
  key: ExcelColumnKey
  label: string
}

const EXCEL_COLUMN_OPTIONS: ExcelColumnOption[] = [
  { key: 'number', label: '#' },
  { key: 'designator', label: 'Поз. обознач.' },
  { key: 'source_name', label: 'Исходное наименование' },
  { key: 'component_type', label: 'Тип элемента' },
  { key: 'parameters', label: 'Параметры' },
  { key: 'english_name', label: 'Список на англ.' },
  { key: 'russian_name', label: 'Список на рус.' },
  { key: 'manufacturer_part_name', label: 'Наимен. произв.' },
  { key: 'manufacturer', label: 'Производитель' },
  { key: 'quantity', label: 'Количество' }
]

const addRequiredExcelColumns = (
  columns: ExcelColumnKey[]
): ExcelColumnKey[] => {
  const selectedColumns = new Set(columns)
  REQUIRED_EXCEL_COLUMN_KEYS.forEach(key => selectedColumns.add(key))
  return EXCEL_COLUMN_KEYS.filter(key => selectedColumns.has(key))
}

export interface TableRow {
  Id: number
  ChipdipQuery: string
  ElitanQuery?: string
  Designator: string
  Name: string
  Type: string
  Parameters: string[]
  Quantity: number
  Links: OrderLink[]
}

interface TableController {
  RowArray: TableRow[]
  RowStatusArray: string[]
  AddRow: (value: TableRow) => void
  Clear: () => void
  RemoveRows: (indexes: number[]) => void
  RaiseMinimum: (indexes: number[], minimum: number) => void
  ToggleStatus: (index: number) => void
  SetStatus: (index: number, value: string) => void
}

export function useTableForm(): TableController {
  const [formState, setFormData] = useState<TableRow[]>([])
  const [rowStatuses, setRowStatus] = useState<string[]>([])

  const SetRowStatusFn = (index: number, value: string) => {
    const newRowStates = [...rowStatuses]
    if (value === 'yellow') {
      const yellowButtonIndex = newRowStates.indexOf('yellow')
      if (yellowButtonIndex !== -1) {
        newRowStates[yellowButtonIndex] = 'gray'
      }
    }
    newRowStates[index] = value
    setRowStatus(newRowStates)
  }

  const Form: TableController = {
    RowArray: formState,
    RowStatusArray: rowStatuses,

    AddRow: (value: TableRow) => {
      setFormData(prevItems => [...prevItems, value])
      setRowStatus(prevItems => [...prevItems, 'gray'])
    },
    Clear: () => {
      setFormData([])
      setRowStatus([])
    },
    RemoveRows: (indexes: number[]) => {
      const removed = new Set(indexes)
      setFormData(rows => rows.filter((_, index) => !removed.has(index)))
      setRowStatus(statuses =>
        statuses.filter((_, index) => !removed.has(index))
      )
    },
    RaiseMinimum: (indexes: number[], minimum: number) => {
      const selected = new Set(indexes)
      setFormData(rows =>
        rows.map((row, index) =>
          selected.has(index)
            ? { ...row, Quantity: Math.max(row.Quantity, minimum) }
            : row
        )
      )
    },

    SetStatus: SetRowStatusFn,

    ToggleStatus: (index: number) => {
      // Поменять цвет нажатой кнопки: gray -> yellow -> green
      if (rowStatuses[index] === 'gray') {
        SetRowStatusFn(index, 'yellow')
      } else if (rowStatuses[index] === 'yellow') {
        SetRowStatusFn(index, 'green')
      } else {
        SetRowStatusFn(index, 'gray')
      }
    }
  }

  return Form
}

interface TableFormProps {
  form: TableController
  selections: Record<Store, Record<number, Offer>>
  renderAi?: RenderAi
  disabled: boolean
  OnDownloadExcelClick?: (
    columns: ExcelColumnKey[],
    urls: ExcelStoreUrls
  ) => void
  OnDeleteRows?: (status: 'green' | 'gray', updateSource: boolean) => void
  OnApplyMinimumLot: (
    settings: MinimumLotSettings,
    updateSource: boolean
  ) => void
  canUpdateSource: boolean
}

function TableForm({
  form,
  selections,
  renderAi,
  disabled,
  OnDownloadExcelClick,
  OnDeleteRows,
  OnApplyMinimumLot,
  canUpdateSource
}: TableFormProps) {
  const excelSettingsStorage = React.useMemo(() => new StorageSettings(), [])
  const [excelColumns, setExcelColumns] = useState<ExcelColumnKey[]>(
    () => excelSettingsStorage.ExcelColumns
  )
  const cards = React.useMemo(
    () => excelCardExport(excelColumns, form.RowArray, selections),
    [excelColumns, form.RowArray, selections]
  )
  const [showExcelSettings, setShowExcelSettings] = useState(false)
  const [settingsSection, setSettingsSection] = useState<'excel' | 'minimum'>(
    'excel'
  )
  const [showDeleteConfirmation, setShowDeleteConfirmation] = useState(false)
  const [deleteStatus, setDeleteStatus] = useState<'green' | 'gray'>('green')
  const [updateSource, setUpdateSource] = useState(false)
  const excelSettingsRef = React.useRef<HTMLDivElement>(null)
  const deleteSettingsRef = React.useRef<HTMLDivElement>(null)
  const matchingRows = form.RowStatusArray.filter(
    status => status === deleteStatus
  ).length

  const confirmDelete = () => {
    if (matchingRows === 0 || !OnDeleteRows) return
    OnDeleteRows(deleteStatus, updateSource && canUpdateSource)
    setShowDeleteConfirmation(false)
    setUpdateSource(false)
  }

  useEffect(() => {
    if (!showExcelSettings && !showDeleteConfirmation) {
      return
    }

    const handleOutsideClick = (event: MouseEvent) => {
      if (
        excelSettingsRef.current &&
        !excelSettingsRef.current.contains(event.target as Node)
      ) {
        setShowExcelSettings(false)
      }
      if (
        deleteSettingsRef.current &&
        !deleteSettingsRef.current.contains(event.target as Node)
      ) {
        setShowDeleteConfirmation(false)
      }
    }
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowExcelSettings(false)
        setShowDeleteConfirmation(false)
      }
    }

    document.addEventListener('mousedown', handleOutsideClick)
    document.addEventListener('keydown', handleEscape)
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick)
      document.removeEventListener('keydown', handleEscape)
    }
  }, [showExcelSettings, showDeleteConfirmation])

  const handleButtonClick = (index: number) => {
    form.ToggleStatus(index)
  }

  const handleLinkClick = (index: number) => {
    form.SetStatus(index, 'yellow')
  }

  const handleDownloadExcelLink = (
    event: React.MouseEvent<HTMLAnchorElement, MouseEvent>
  ) => {
    event.preventDefault()

    if (OnDownloadExcelClick) {
      OnDownloadExcelClick(excelColumns, cards.urls)
    }
  }

  const handleExcelColumnChange = (key: ExcelColumnKey, checked: boolean) => {
    const nextColumns = addRequiredExcelColumns(
      checked
        ? [...excelColumns, key]
        : excelColumns.filter(column => column !== key)
    )
    setExcelColumns(nextColumns)
    excelSettingsStorage.ExcelColumns = nextColumns
  }

  const columnCheckbox = (key: ExcelColumnKey, label: string) => (
    <input
      className="form-check-input"
      type="checkbox"
      id={`excel-column-${key}`}
      aria-label={label}
      title={key.startsWith('ai_') ? key : label}
      checked={excelColumns.includes(key)}
      disabled={REQUIRED_EXCEL_COLUMN_KEYS.includes(key)}
      onChange={event => handleExcelColumnChange(key, event.target.checked)}
    />
  )

  return (
    <>
      <div className="row p-1">
        <div className="col-md-5 d-flex flex-column justify-content-end">
          <p className="h5">Таблица для заказа</p>
          {!disabled && (renderAi || cards.selected > 0) && (
            <div className="small mb-2" role="status">
              {!cards.selected ? (
                'Для экспорта карточек ИИ отметьте товары галочкой рядом с названием.'
              ) : cards.included < cards.selected ? (
                <span className="text-warning-emphasis">
                  Карточки ИИ в Excel · {cards.included} из {cards.selected}.
                  Проверьте включённые столбцы.
                </span>
              ) : (
                <>Карточки ИИ в Excel · {cards.included}</>
              )}
            </div>
          )}
        </div>
        {!disabled && (
          <div className="col-md-auto ms-auto d-flex align-items-end justify-content-md-end">
            <div className="d-flex align-items-center gap-2">
              <a href="#" onClick={handleDownloadExcelLink}>
                Скачать в Excel
              </a>
              <div className="position-relative" ref={excelSettingsRef}>
                <button
                  type="button"
                  className="btn btn-outline-secondary btn-sm d-flex align-items-center justify-content-center"
                  aria-label="Настройки списка"
                  title="Настройки списка"
                  aria-expanded={showExcelSettings}
                  onClick={() => {
                    setShowDeleteConfirmation(false)
                    setShowExcelSettings(value => !value)
                  }}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="18"
                    height="18"
                    viewBox="0 0 16 16"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <path d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 0 1-2.105.872l-.31-.17c-1.284-.7-2.686.702-1.986 1.986l.17.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 0 1 .872 2.105l-.17.31c-.7 1.284.702 2.686 1.986 1.986l.311-.17a1.464 1.464 0 0 1 2.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 0 1 2.105-.872l.31.17c1.284.7 2.686-.702 1.986-1.986l-.17-.311a1.464 1.464 0 0 1 .872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 0 1-.872-2.105l.17-.31c.7-1.284-.702-2.686-1.986-1.986l-.311.17a1.464 1.464 0 0 1-2.105-.872l-.1-.34zM8 10.93a2.929 2.929 0 1 1 0-5.858 2.929 2.929 0 0 1 0 5.858z" />
                  </svg>
                </button>
                {showExcelSettings && (
                  <div className="dropdown-menu show end-0 export-settings-menu p-3">
                    <div
                      className="d-flex gap-2 mb-3"
                      role="group"
                      aria-label="Раздел настроек списка"
                    >
                      <button
                        type="button"
                        className={`btn btn-sm ${settingsSection === 'excel' ? 'btn-primary' : 'btn-outline-secondary'}`}
                        aria-pressed={settingsSection === 'excel'}
                        onClick={() => setSettingsSection('excel')}
                      >
                        Столбцы Excel
                      </button>
                      <button
                        type="button"
                        className={`btn btn-sm ${settingsSection === 'minimum' ? 'btn-primary' : 'btn-outline-secondary'}`}
                        aria-pressed={settingsSection === 'minimum'}
                        onClick={() => setSettingsSection('minimum')}
                      >
                        Минимальные партии
                      </button>
                    </div>
                    {settingsSection === 'minimum' ? (
                      <MinimumLotSettingsForm
                        rows={form.RowArray}
                        statuses={form.RowStatusArray}
                        canUpdateSource={canUpdateSource}
                        onApply={OnApplyMinimumLot}
                      />
                    ) : (
                      <>
                        <table className="table table-sm text-center mb-2">
                          <thead>
                            <tr>
                              <th className="text-start">Магазин</th>
                              <th>Поиск</th>
                              <th>Карточка ИИ</th>
                              <th>Выбрано</th>
                            </tr>
                          </thead>
                          <tbody>
                            {STORES.map(store => (
                              <tr key={store}>
                                <th
                                  scope="row"
                                  className="text-start fw-normal"
                                >
                                  {STORE_LABELS[store]}
                                </th>
                                <td>
                                  {columnCheckbox(
                                    `store_${store}`,
                                    `Поиск · ${STORE_LABELS[store]}`
                                  )}
                                </td>
                                <td>
                                  {columnCheckbox(
                                    `ai_${store}`,
                                    `Карточка ИИ · ${STORE_LABELS[store]}`
                                  )}
                                </td>
                                <td>{cards.counts[store]}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        <p className="small text-body-secondary mb-2">
                          Здесь вы включаете столбцы. Чтобы добавить ссылку на
                          товар, отметьте его в карточке или используйте
                          массовый выбор в разделе «Поиск через ИИ».
                        </p>
                        <p className="fw-semibold mb-2">Данные компонентов</p>
                        {EXCEL_COLUMN_OPTIONS.map(option => (
                          <div className="form-check" key={option.key}>
                            {columnCheckbox(option.key, option.label)}
                            <label
                              className="form-check-label"
                              htmlFor={`excel-column-${option.key}`}
                            >
                              {option.label}
                              {REQUIRED_EXCEL_COLUMN_KEYS.includes(
                                option.key
                              ) && (
                                <span className="text-body-secondary small">
                                  {' '}
                                  (обязательно)
                                </span>
                              )}
                            </label>
                          </div>
                        ))}
                      </>
                    )}
                  </div>
                )}
              </div>
              <div className="position-relative" ref={deleteSettingsRef}>
                <button
                  type="button"
                  className="btn btn-outline-danger btn-sm d-flex align-items-center justify-content-center"
                  aria-label="Удалить строки"
                  title="Удалить строки"
                  aria-expanded={showDeleteConfirmation}
                  onClick={() => {
                    setShowExcelSettings(false)
                    setShowDeleteConfirmation(value => !value)
                  }}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="18"
                    height="18"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M2.5 3.5h11M5 3.5V2h6v1.5M4 3.5l.5 10h7l.5-10M6.5 6v5M9.5 6v5" />
                  </svg>
                </button>
                {showDeleteConfirmation && (
                  <div
                    className="dropdown-menu show end-0 delete-rows-menu p-3"
                    role="group"
                    aria-label="Удаление строк таблицы"
                  >
                    <p className="fw-semibold mb-2">Какие строки удалить?</p>
                    <div className="form-check">
                      <input
                        className="form-check-input"
                        type="radio"
                        name="delete-row-status"
                        id="delete-green-rows"
                        checked={deleteStatus === 'green'}
                        onChange={() => setDeleteStatus('green')}
                      />
                      <label
                        className="form-check-label"
                        htmlFor="delete-green-rows"
                      >
                        С зелёной отметкой (
                        {
                          form.RowStatusArray.filter(
                            status => status === 'green'
                          ).length
                        }
                        )
                      </label>
                    </div>
                    <div className="form-check">
                      <input
                        className="form-check-input"
                        type="radio"
                        name="delete-row-status"
                        id="delete-gray-rows"
                        checked={deleteStatus === 'gray'}
                        onChange={() => setDeleteStatus('gray')}
                      />
                      <label
                        className="form-check-label"
                        htmlFor="delete-gray-rows"
                      >
                        С серой отметкой (
                        {
                          form.RowStatusArray.filter(
                            status => status === 'gray'
                          ).length
                        }
                        )
                      </label>
                    </div>
                    <div className="form-check mt-2">
                      <input
                        className="form-check-input"
                        type="checkbox"
                        id="update-source-after-delete"
                        checked={updateSource && canUpdateSource}
                        disabled={!canUpdateSource}
                        onChange={event =>
                          setUpdateSource(event.target.checked)
                        }
                      />
                      <label
                        className="form-check-label"
                        htmlFor="update-source-after-delete"
                      >
                        Также удалить эти строки из исходного списка
                      </label>
                    </div>
                    {!canUpdateSource && (
                      <p className="text-body-secondary small mb-2">
                        Исходный список отличается от обработанного. Для его
                        изменения сначала нажмите «Обработать».
                      </p>
                    )}
                    <div className="d-flex gap-2 mt-3">
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={matchingRows === 0}
                        onClick={confirmDelete}
                      >
                        Подтвердить удаление ({matchingRows})
                      </button>
                      <button
                        type="button"
                        className="btn btn-outline-secondary btn-sm"
                        onClick={() => setShowDeleteConfirmation(false)}
                      >
                        Отмена
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
      <div className="bd-example-snippet bd-code-snippet">
        <div className="bd-example m-0 border-0 table-responsive bom-table">
          <table id="res_table" className="table table-hover">
            <thead>
              <tr>
                <th scope="col">#</th>
                <th scope="col">Поз. обозначение</th>
                <th scope="col">Наименование</th>
                <th scope="col">Тип</th>
                <th scope="col">Параметры</th>
                <th scope="col">Количество</th>
                <th scope="col">Ссылки</th>
                {renderAi && <th scope="col">Поиск ИИ</th>}
                <th scope="col" className="text-center">
                  Статус
                </th>
              </tr>
            </thead>
            <tbody id="res_table_body">
              {!disabled && (
                <>
                  {form.RowArray.map((item, index) => {
                    const ai = renderAi?.(index, () => handleLinkClick(index))
                    return (
                      <React.Fragment key={item.Id}>
                        <tr
                          className={
                            index % 2 === 0
                              ? 'align-middle bom-striped'
                              : 'align-middle'
                          }
                        >
                          <th scope="row">{(index + 1).toString()}</th>
                          <td>{item.Designator || '—'}</td>
                          <td>{item.Name}</td>
                          <td>{item.Type}</td>
                          <td style={{ fontSize: '12px' }}>
                            {item.Parameters.map((parameter, index) => (
                              <span key={index}>
                                {parameter}
                                <br />
                              </span>
                            ))}
                          </td>
                          <td>{item.Quantity.toString()}</td>
                          <td>
                            <LinkArray
                              Links={item.Links}
                              HandleClick={() => handleLinkClick(index)}
                            />
                          </td>
                          {ai && <td>{ai.cell}</td>}
                          <td className="text-center">
                            <button
                              className={`circle-button ${form.RowStatusArray[index]}`}
                              onClick={() => handleButtonClick(index)}
                            />
                          </td>
                        </tr>
                        {ai?.details && (
                          <tr>
                            <td colSpan={9} className="bg-body-tertiary p-3">
                              {ai.details}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    )
                  })}
                </>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

export default TableForm
