import React, { useEffect, useState } from 'react'
import SourceDataForm, { useSourceDataForm } from '../forms/SourceDataForm'
import $ from 'jquery'
import ModalForm, { useModalForm } from '../forms/ModalForm'
import TableForm, { useTableForm, TableRow } from '../forms/TableForm'
import ChipdipForm from '../forms/ChipdipForm'
import { emptyStoreMap, Offer, STORES, Store } from '../ts/chipdip'
import { PostingError, usePosting } from '../hooks/usePosting'
import BomVariationsForm from '../forms/BomVariationsForm'
import LoadingIndicator from '../components/LoadingIndicator'
import { StorageSettings } from '../ts/StorageSettings'
import {
  BomRequest,
  ParseResult,
  ResultLink,
  ApiUrls,
  ManufacturersList,
  ExcelColumnKey
} from '../ts/api'
import ManufacturerSettingsForm, {
  useManufacturerSettingsForm
} from '../forms/ManufacturerSettingsForm'
import { useFetching } from '../hooks/useFetching'
import {
  MinimumLotSettings,
  matchingMinimumLotIndexes,
  raiseSourceMinimum
} from '../ts/minimumLots'

function MainContainer() {
  const API_URL = ApiUrls.API_URL
  const API_EXCEL = ApiUrls.DOWNLOAD_EXCEL_URL
  const API_MANUFACTURERS = ApiUrls.MANUFACTURERS_LIST_URL

  const srcDataForm = useSourceDataForm()
  const modalListForm = useModalForm()
  const tableForm = useTableForm()
  const ManSettingsForm = useManufacturerSettingsForm()
  const [SendRequest, post_err_bomvariant, isLoadingPost] = usePosting(false)
  const [GetData, get_err] = useFetching(false)
  const [isLoadingExcel, SetIsLoadingExcel] = useState(false)
  const [NeedToLoad, setNeedToLoad] = useState(true)
  const Storage: StorageSettings = new StorageSettings()
  const [BomParseResult, SetBomParseResult] = useState<ParseResult[]>([])
  const [LastBomRequest, SetLastBomRequest] = useState<BomRequest>()
  const [ShowWarning, SetShowWarning] = useState(false)
  const [bomRevision, setBomRevision] = useState(0)
  const [storeOffers, setStoreOffers] = useState<
    Record<Store, Record<number, Offer>>
  >(() => emptyStoreMap<Record<number, Offer>>(() => ({})))

  const setStoreSelection = (store: Store, value: Record<number, Offer>) => {
    setStoreOffers(previous => ({ ...previous, [store]: value }))
  }

  const HandleShowWarning = () => {
    if (BomParseResult.length > 0) {
      SetShowWarning(true)
    }
  }

  useEffect(() => {
    if (NeedToLoad) {
      ManSettingsForm.SetSmdResManIndex(0)
      ManSettingsForm.SetSmdCerCapManIndex(0)
      ManSettingsForm.SetSmdTantCapManIndex(0)
      Storage.LoadConfig()

      GetData(API_MANUFACTURERS)
        .then((value: ManufacturersList) => {
          ManSettingsForm.SetSmdResMan(value.res_smd)
          ManSettingsForm.SetSmdCerCapMan(value.cer_cap_smd)
          ManSettingsForm.SetSmdTantCapMan(value.tant_cap_smd)

          if (Storage.ManSmdResIndex < value.res_smd.length) {
            ManSettingsForm.SetSmdResManIndex(Storage.ManSmdResIndex)
          }

          if (Storage.ManSmdCerCapIndex < value.cer_cap_smd.length) {
            ManSettingsForm.SetSmdCerCapManIndex(Storage.ManSmdCerCapIndex)
          }

          if (Storage.ManSmdTantCapIndex < value.tant_cap_smd.length) {
            ManSettingsForm.SetSmdTantCapManIndex(Storage.ManSmdTantCapIndex)
          }
        })
        .catch((err: any) => {
          alert('Не удалось загрузить список производителей')
        })

      srcDataForm.SetSaveBom(Storage.SaveBom)
      srcDataForm.SetSaveFilters(Storage.SaveFilter)
      srcDataForm.SetSaveAiSearch(Storage.SaveAiSearch)

      if (Storage.SaveBom) {
        srcDataForm.SetBomList(Storage.Bom)
      }

      if (Storage.SaveFilter) {
        srcDataForm.SetSkipResTol(Storage.SkipResTol)

        srcDataForm.SetSkipResPower(Storage.SkipResPwr)

        srcDataForm.SetSkipCapTol(Storage.SkipCapTol)

        srcDataForm.SetSkipCapVoltage(Storage.SkipCapVolt)

        srcDataForm.SetSkipCapDiel(Storage.SkipCapDiel)
      }
      setNeedToLoad(false)
    }
    return () => {}
  })

  const replaceAll = (str: string, find: string, replace: string) => {
    return str.replace(new RegExp(find, 'g'), replace)
  }
  const canUpdateSource =
    LastBomRequest !== undefined &&
    replaceAll(srcDataForm.BomList, ';', '\t') === LastBomRequest.bom

  const GetRequest = (): BomRequest => {
    var data: BomRequest = {
      bom: replaceAll(srcDataForm.BomList, ';', '\t'),
      cap_filter: {
        skip_tol: srcDataForm.SkipCapTol,
        skip_dielectric: srcDataForm.SkipCapDiel,
        skip_voltage: srcDataForm.SkipCapVoltage
      },
      res_filter: {
        skip_power: srcDataForm.SkipResPower,
        skip_tol: srcDataForm.SkipResTol
      },
      count: srcDataForm.Quantity,
      tech_res: srcDataForm.TechReserve * 0.01 + 1.0,
      man_settings: {
        smd_cer_cap:
          ManSettingsForm.SmdCerCapMan[ManSettingsForm.SmdCerCapManIndex],
        smd_res: ManSettingsForm.SmdResMan[ManSettingsForm.SmdResManIndex],
        smd_tant_cap:
          ManSettingsForm.SmdTantCapMan[ManSettingsForm.SmdTantCapManIndex]
      }
    }

    return data
  }

  const OnBomListTextInput = (val: string) => {
    Storage.Bom = val
    HandleShowWarning()
  }

  const OnSaveBomCheckedChanged = (val: boolean) => {
    Storage.SaveBom = val
    Storage.Bom = srcDataForm.BomList
  }
  const OnSaveAiSearchCheckedChanged = (val: boolean) => {
    Storage.SaveAiSearch = val
  }
  const OnSaveFiltersCheckedChanged = (val: boolean) => {
    Storage.SaveFilter = val

    Storage.SkipResPwr = srcDataForm.SkipResPower
    Storage.SkipResTol = srcDataForm.SkipResTol

    Storage.SkipCapTol = srcDataForm.SkipCapTol
    Storage.SkipCapDiel = srcDataForm.SkipCapDiel
    Storage.SkipCapVolt = srcDataForm.SkipCapVoltage
  }
  const OnSkipResTolCheckedChanged = (val: boolean) => {
    Storage.SkipResTol = val
    HandleShowWarning()
  }
  const OnSkipResPwrCheckedChanged = (val: boolean) => {
    Storage.SkipResPwr = val
    HandleShowWarning()
  }
  const OnSkipCapTolCheckedChanged = (val: boolean) => {
    Storage.SkipCapTol = val
    HandleShowWarning()
  }
  const OnSkipCapVoltCheckedChanged = (val: boolean) => {
    Storage.SkipCapVolt = val
    HandleShowWarning()
  }
  const OnSkipCapDielCheckedChanged = (val: boolean) => {
    Storage.SkipCapDiel = val
    HandleShowWarning()
  }

  const OnSubmitButtonClick = () => {
    const data: BomRequest = GetRequest()
    SendRequest(API_URL, data)
      .then((value: ParseResult[]) => {
        SetLastBomRequest(data)
        setBomRevision(revision => revision + 1)
        setStoreOffers(emptyStoreMap<Record<number, Offer>>(() => ({})))
        SetBomParseResult(value)
        SetShowWarning(false)
        tableForm.Clear()
        value.forEach(item => {
          const Row: TableRow = {
            Id: item.source_line,
            ChipdipQuery: item.ru.trim() || item.name.trim(),
            ElitanQuery: item.elitan?.trim(),
            Designator: item.designator,
            Links: item.ordering.map((link: ResultLink) => ({
              OrderLink: link.order_link,
              StoreName: link.store_name
            })),
            Name: item.name,
            Parameters: item.params,
            Quantity: item.count,
            Type: item.type
          }

          tableForm.AddRow(Row)
        })
      })
      .catch((error: unknown) => {
        if (error instanceof PostingError && error.line !== null) {
          srcDataForm.SetBomListErr(error.message)
          srcDataForm.SetBomListErrLine(error.line)
          return
        }

        alert(
          error instanceof Error ? error.message : 'Потеряна связь с сервером'
        )
      })
  }

  const OnEnButtonClick = () => {
    modalListForm.Clear()
    modalListForm.SetTitleText('Список для заказа (ед. измер. на англ.)')
    BomParseResult.forEach(item => {
      modalListForm.AddModalTextRow(`${item.en}\t${item.count}`)
    })
    modalListForm.Show()
  }

  const OnRuButtonClick = () => {
    modalListForm.Clear()
    modalListForm.SetTitleText('Список для заказа (ед. измер. на рус.)')
    BomParseResult.forEach(item => {
      modalListForm.AddModalTextRow(`${item.ru}\t${item.count}`)
    })
    modalListForm.Show()
  }

  const OnElitanButtonClick = () => {
    modalListForm.Clear()
    modalListForm.SetTitleText('Список для заказа (магазин Элитан)')
    BomParseResult.forEach((item, index) => {
      const selected = storeOffers.elitan[tableForm.RowArray[index]?.Id]
      modalListForm.AddModalTextRow(
        `${selected?.title ?? item.elitan}\t${item.count}`
      )
    })
    modalListForm.Show()
  }

  const OnManufacturersNamesButtonClick = () => {
    modalListForm.Clear()
    modalListForm.SetTitleText('Список для заказа (наим. произв.)')
    BomParseResult.forEach(item => {
      modalListForm.AddModalTextRow(
        `${item.manufacturer_info.component_name}\t${item.count}\t${item.manufacturer_info.manufacturer_name}`
      )
    })
    modalListForm.Show()
  }

  const OnDownloadExcelClick = (excelColumns: ExcelColumnKey[]) => {
    const storeUrls = STORES.reduce(
      (urls, store) => ({
        ...urls,
        [store]: tableForm.RowArray.map(
          row => storeOffers[store][row.Id]?.url ?? null
        )
      }),
      {} as Record<Store, (string | null)[]>
    )
    const data = {
      ...LastBomRequest,
      final_quantities: BomParseResult.map(item => item.count),
      chipdip_urls: storeUrls.chipdip,
      store_urls: storeUrls,
      excel_columns: excelColumns
    }
    SetIsLoadingExcel(true)
    // Отправляем POST-запрос
    $.ajax({
      url: API_EXCEL,
      type: 'POST',
      contentType: 'application/json',
      data: JSON.stringify(data),
      xhrFields: {
        responseType: 'blob' // Важный момент, чтобы получить файл
      },
      success: function (blob) {
        // Создаем URL для скачивания файла
        // Создаем ссылку на скачивание файла
        const url = window.URL.createObjectURL(new Blob([blob]))
        const link = document.createElement('a')
        link.href = url
        link.setAttribute('download', 'ResultTable.xlsx') // Имя файла
        document.body.appendChild(link)
        link.click()
        link.parentNode.removeChild(link)
        SetIsLoadingExcel(false)
      },
      error: function (xhr, status, error) {
        SetIsLoadingExcel(false)
        alert('Потеряна связь с сервером')
      }
    })
  }

  const OnApplyMinimumLot = (
    settings: MinimumLotSettings,
    updateSource: boolean
  ) => {
    if (!LastBomRequest) return
    const indexes = matchingMinimumLotIndexes(
      tableForm.RowArray,
      tableForm.RowStatusArray,
      settings
    )
    if (indexes.length === 0) return
    const selected = new Set(indexes)
    SetBomParseResult(
      BomParseResult.map((item, index) =>
        selected.has(index)
          ? { ...item, count: Math.max(item.count, settings.minimum) }
          : item
      )
    )
    tableForm.RaiseMinimum(indexes, settings.minimum)

    if (updateSource && canUpdateSource) {
      const sourceLines = new Set(
        indexes.map(index => BomParseResult[index].source_line)
      )
      const updatedSource = raiseSourceMinimum(
        srcDataForm.BomList,
        sourceLines,
        settings.minimum
      )
      srcDataForm.SetBomList(updatedSource)
      Storage.Bom = updatedSource
      SetLastBomRequest({
        ...LastBomRequest,
        bom: replaceAll(updatedSource, ';', '\t')
      })
    }
  }

  const OnDeleteRows = (status: 'green' | 'gray', updateSource: boolean) => {
    if (!LastBomRequest) return

    const indexes = tableForm.RowStatusArray.flatMap((rowStatus, index) =>
      rowStatus === status ? [index] : []
    )
    if (indexes.length === 0) return

    const removedIndexes = new Set(indexes)
    const removedSourceLines = new Set(
      indexes.map(index => BomParseResult[index].source_line)
    )
    const sourceLineMap = new Map<number, number>()
    const remainingBomLines = LastBomRequest.bom
      .split('\n')
      .filter((_, index) => {
        if (removedSourceLines.has(index + 1)) return false
        sourceLineMap.set(index + 1, sourceLineMap.size + 1)
        return true
      })
    const remainingBom = remainingBomLines.join('\n')

    SetBomParseResult(
      BomParseResult.filter((_, index) => !removedIndexes.has(index)).map(
        item => ({
          ...item,
          source_line: sourceLineMap.get(item.source_line)!
        })
      )
    )
    tableForm.RemoveRows(indexes)
    SetLastBomRequest({ ...LastBomRequest, bom: remainingBom })

    if (updateSource && canUpdateSource) {
      const updatedSource = srcDataForm.BomList.split('\n')
        .filter((_, index) => !removedSourceLines.has(index + 1))
        .join('\n')
      srcDataForm.SetBomList(updatedSource)
      Storage.Bom = updatedSource
      srcDataForm.SetBomListErr('')
      srcDataForm.SetBomListErrLine(null)
    } else {
      SetShowWarning(true)
    }
  }

  const OnManufacturerSettingsClick = () => {
    ManSettingsForm.Show()
  }

  const OnSmdResManChanged = (index: number) => {
    Storage.ManSmdResIndex = index
    HandleShowWarning()
  }

  const OnSmdCerCapManChanged = (index: number) => {
    Storage.ManSmdCerCapIndex = index
    HandleShowWarning()
  }

  const OnSmdTantCapManChanged = (index: number) => {
    Storage.ManSmdTantCapIndex = index
    HandleShowWarning()
  }

  const OnQuantitySpinBoxChanged = (value: number) => {
    HandleShowWarning()
  }

  const OnTechReserveSpinBoxChanged = (value: number) => {
    HandleShowWarning()
  }

  return (
    <>
      <SourceDataForm
        form={srcDataForm}
        OnHandleButtonClick={OnSubmitButtonClick}
        OnBomListTextInput={OnBomListTextInput}
        OnSaveBomCheckedChanged={OnSaveBomCheckedChanged}
        OnSaveFiltersCheckedChanged={OnSaveFiltersCheckedChanged}
        OnSaveAiSearchCheckedChanged={OnSaveAiSearchCheckedChanged}
        OnSkipCapDielCheckedChanged={OnSkipCapDielCheckedChanged}
        OnSkipCapTolCheckedChanged={OnSkipCapTolCheckedChanged}
        OnSkipCapVoltCheckedChanged={OnSkipCapVoltCheckedChanged}
        OnSkipResPwrCheckedChanged={OnSkipResPwrCheckedChanged}
        OnSkipResTolCheckedChanged={OnSkipResTolCheckedChanged}
        OnManufacturerSettingsClick={OnManufacturerSettingsClick}
        OnQuantitySpinBoxChanged={OnQuantitySpinBoxChanged}
        OnTechReserveSpinBoxChanged={OnTechReserveSpinBoxChanged}
      />
      <div className="my-3 p-3 bg-body rounded shadow-sm">
        <p className="h4 mb-2">Результаты</p>
        {ShowWarning && (
          <div className="alert alert-warning text-center" role="alert">
            Исходный список или настройки отличаются от показанных результатов.
            Чтобы обновить результаты, нажмите «Обработать».
          </div>
        )}
        <BomVariationsForm
          OnEnButtonClick={OnEnButtonClick}
          OnRuButtonClick={OnRuButtonClick}
          OnElitanButtonClick={OnElitanButtonClick}
          OnManufacturersNamesButtonClick={OnManufacturersNamesButtonClick}
          disabled={BomParseResult.length === 0}
        />
        <ModalForm form={modalListForm} csv_link={ApiUrls.DOWNLOAD_CSV_URL} />
        <ManufacturerSettingsForm
          form={ManSettingsForm}
          OnSmdCerCapManChanged={OnSmdCerCapManChanged}
          OnSmdResManChanged={OnSmdResManChanged}
          OnSmdTantCapManChanged={OnSmdTantCapManChanged}
        />
        <ChipdipForm
          key={bomRevision}
          saveAiSearch={srcDataForm.SaveAiSearch}
          selections={storeOffers}
          setSelection={setStoreSelection}
          parts={tableForm.RowArray.map(row => ({
            id: row.Id,
            designator: row.Designator,
            name: row.Name.trim(),
            query: row.ChipdipQuery,
            elitanQuery: row.ElitanQuery,
            quantity: row.Quantity
          }))}
        >
          {renderAi => (
            <TableForm
              form={tableForm}
              renderAi={renderAi}
              disabled={BomParseResult.length === 0}
              OnDownloadExcelClick={OnDownloadExcelClick}
              OnDeleteRows={OnDeleteRows}
              OnApplyMinimumLot={OnApplyMinimumLot}
              canUpdateSource={canUpdateSource}
            />
          )}
        </ChipdipForm>
      </div>
      {(isLoadingPost || isLoadingExcel) && (
        <div className="loading-overlay">
          <LoadingIndicator />
        </div>
      )}
    </>
  )
}

export default MainContainer
