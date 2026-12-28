import { StorageValue } from './StorageValue'
import { emptyStoreMap, Store, STORES } from './chipdip'
import {
  DEFAULT_EXCEL_COLUMN_KEYS,
  EXCEL_COLUMN_KEYS,
  ExcelColumnKey,
  REQUIRED_EXCEL_COLUMN_KEYS
} from './api'

export interface AiSearchSettings {
  checked: Record<Store, boolean>
  visible: boolean
  autoExpand: boolean
}

export class StorageSettings {
  private _SaveBom: StorageValue<boolean>
  private _SaveFilter: StorageValue<boolean>
  private _SaveAiSearch = new StorageValue('save_ai_search', false)
  private _AiSearch = new StorageValue('ai_search_settings', '')

  private _Bom: StorageValue<string>

  private _SkipResTol: StorageValue<boolean>
  private _SkipResPwr: StorageValue<boolean>

  private _SkipCapTol: StorageValue<boolean>
  private _SkipCapVolt: StorageValue<boolean>
  private _SkipCapDiel: StorageValue<boolean>

  private _ManSmdResIndex: StorageValue<number>
  private _ManSmdCerCapIndex: StorageValue<number>
  private _ManSmdTantCapIndex: StorageValue<number>

  private _LegacyExcelColumns = new StorageValue('excel_export_columns', '')
  private _ExcelColumns = new StorageValue('excel_export_columns_v2', '')

  constructor() {
    const SAVE_BOM_STORAGE_KEY = 'save_bom'
    const SAVE_FILTERS_STORAGE_KEY = 'save_filter'
    const BOM_STORAGE_KEY = 'bom_content'

    const SKIP_RES_TOL_STORAGE_KEY = 'skip_res_tol'
    const SKIP_RES_PWR_STORAGE_KEY = 'skip_res_pwr'

    const SKIP_CAP_TOL_STORAGE_KEY = 'skip_cap_tol'
    const SKIP_CAP_VOLT_STORAGE_KEY = 'skip_cap_volt'
    const SKIP_CAP_DIEL_STORAGE_KEY = 'skip_cap_diel'

    const MAN_SMDRES_INDEX_STORAGE_KEY = 'man_smdres_ind'
    const MAN_SMDCERCAP_INDEX_STORAGE_KEY = 'man_cercap_ind'
    const MAN_SMDTANTCAP_INDEX_STORAGE_KEY = 'man_tantcap_ind'

    this._ManSmdResIndex = new StorageValue<number>(
      MAN_SMDRES_INDEX_STORAGE_KEY,
      0
    )
    this._ManSmdCerCapIndex = new StorageValue<number>(
      MAN_SMDCERCAP_INDEX_STORAGE_KEY,
      0
    )
    this._ManSmdTantCapIndex = new StorageValue<number>(
      MAN_SMDTANTCAP_INDEX_STORAGE_KEY,
      0
    )

    this._SaveBom = new StorageValue<boolean>(SAVE_BOM_STORAGE_KEY, false)
    this._SaveFilter = new StorageValue<boolean>(
      SAVE_FILTERS_STORAGE_KEY,
      false
    )
    this._Bom = new StorageValue<string>(BOM_STORAGE_KEY, '')

    this._SkipResTol = new StorageValue<boolean>(
      SKIP_RES_TOL_STORAGE_KEY,
      false
    )
    this._SkipResPwr = new StorageValue<boolean>(
      SKIP_RES_PWR_STORAGE_KEY,
      false
    )

    this._SkipCapTol = new StorageValue<boolean>(
      SKIP_CAP_TOL_STORAGE_KEY,
      false
    )
    this._SkipCapVolt = new StorageValue<boolean>(
      SKIP_CAP_VOLT_STORAGE_KEY,
      false
    )
    this._SkipCapDiel = new StorageValue<boolean>(
      SKIP_CAP_DIEL_STORAGE_KEY,
      false
    )
  }

  get ManSmdResIndex() {
    return this._ManSmdResIndex.Val
  }

  set ManSmdResIndex(val) {
    this._ManSmdResIndex.Val = val
  }

  get ManSmdCerCapIndex() {
    return this._ManSmdCerCapIndex.Val
  }

  set ManSmdCerCapIndex(val) {
    this._ManSmdCerCapIndex.Val = val
  }

  get ManSmdTantCapIndex() {
    return this._ManSmdTantCapIndex.Val
  }

  set ManSmdTantCapIndex(val) {
    this._ManSmdTantCapIndex.Val = val
  }

  private readExcelColumns(saved: string, legacy = false): ExcelColumnKey[] {
    try {
      if (!saved) return DEFAULT_EXCEL_COLUMN_KEYS
      const storedColumns: unknown = JSON.parse(saved)
      if (Array.isArray(storedColumns)) {
        const selectedColumns = new Set<ExcelColumnKey>(
          storedColumns.filter(
            (key): key is ExcelColumnKey =>
              typeof key === 'string' &&
              EXCEL_COLUMN_KEYS.includes(key as ExcelColumnKey)
          )
        )
        // The old store column included selected cards as well as search links.
        if (
          legacy &&
          !STORES.some(store => selectedColumns.has(`ai_${store}`))
        ) {
          for (const store of STORES) {
            if (selectedColumns.has(`store_${store}`))
              selectedColumns.add(`ai_${store}`)
          }
        }
        REQUIRED_EXCEL_COLUMN_KEYS.forEach(key => selectedColumns.add(key))
        return EXCEL_COLUMN_KEYS.filter(key => selectedColumns.has(key))
      }
    } catch {
      // Поврежденные настройки заменяются значениями по умолчанию.
    }

    return DEFAULT_EXCEL_COLUMN_KEYS
  }

  get ExcelColumns(): ExcelColumnKey[] {
    const current = this._ExcelColumns.Val
    return this.readExcelColumns(
      current || this._LegacyExcelColumns.Val,
      !current
    )
  }

  set ExcelColumns(val: ExcelColumnKey[]) {
    this._ExcelColumns.Val = JSON.stringify(val)
  }

  get SaveBom() {
    return this._SaveBom.Val
  }

  set SaveBom(val) {
    this._SaveBom.Val = val
  }

  get SaveFilter() {
    return this._SaveFilter.Val
  }

  set SaveFilter(val) {
    this._SaveFilter.Val = val
  }

  get SaveAiSearch() {
    return this._SaveAiSearch.Val
  }

  set SaveAiSearch(val: boolean) {
    this._SaveAiSearch.Val = val
    if (!val) this._AiSearch.Clear()
  }

  get AiSearch(): AiSearchSettings {
    const settings = {
      checked: emptyStoreMap(() => true),
      visible: false,
      autoExpand: false
    }
    if (!this.SaveAiSearch) return settings

    try {
      const saved = JSON.parse(this._AiSearch.Val || '{}')
      for (const store of STORES) {
        const checked = saved?.checked?.[store]
        if (typeof checked === 'boolean') settings.checked[store] = checked
      }
      settings.visible = saved?.visible === true
      settings.autoExpand = saved?.autoExpand === true
    } catch {
      // При повреждении записи оставляем настройки по умолчанию.
    }
    return settings
  }

  set AiSearch(settings: AiSearchSettings) {
    if (this.SaveAiSearch) this._AiSearch.Val = JSON.stringify(settings)
  }

  get Bom() {
    return this._Bom.Val
  }

  set Bom(val) {
    if (this.SaveBom) {
      this._Bom.Val = val
    }
  }

  get SkipResTol() {
    return this._SkipResTol.Val
  }

  set SkipResTol(val) {
    if (this.SaveFilter) {
      this._SkipResTol.Val = val
    }
  }

  get SkipResPwr() {
    return this._SkipResPwr.Val
  }

  set SkipResPwr(val) {
    if (this.SaveFilter) {
      this._SkipResPwr.Val = val
    }
  }

  get SkipCapVolt() {
    return this._SkipCapVolt.Val
  }

  set SkipCapVolt(val) {
    if (this.SaveFilter) {
      this._SkipCapVolt.Val = val
    }
  }

  get SkipCapTol() {
    return this._SkipCapTol.Val
  }

  set SkipCapTol(val) {
    if (this.SaveFilter) {
      this._SkipCapTol.Val = val
    }
  }

  get SkipCapDiel() {
    return this._SkipCapDiel.Val
  }

  set SkipCapDiel(val) {
    if (this.SaveFilter) {
      this._SkipCapDiel.Val = val
    }
  }

  LoadConfig() {
    const legacy = this._LegacyExcelColumns.Val
    if (legacy && !this._ExcelColumns.Val) {
      this.ExcelColumns = this.readExcelColumns(legacy, true)
    }
    if (!this.SaveBom) {
      this._Bom.Clear()
    }

    if (!this.SaveFilter) {
      this._SkipCapDiel.Clear()
      this._SkipCapTol.Clear()
      this._SkipCapVolt.Clear()
      this._SkipResPwr.Clear()
      this._SkipResTol.Clear()
    }
  }
}
