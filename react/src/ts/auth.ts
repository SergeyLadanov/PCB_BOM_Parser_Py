import { StorageValue } from './StorageValue'

export interface AuthData {
  userName: string
  apiKey: string
  folderId: string
  remember: boolean
}

export const AUTH_USER_NAME_KEY = 'ai_user_name'
export const AUTH_API_KEY_KEY = 'ai_api_key'
export const AUTH_FOLDER_ID_KEY = 'ai_folder_id'
export const AUTH_REMEMBER_KEY = 'ai_remember'
export const AUTH_SCHEMA_KEY = 'ai_auth_schema'
export const AUTH_SCHEMA_VERSION = '2'
export const FOLDER_ID_PATTERN = /^[a-z0-9]{20}$/

const credentialKeys = [
  AUTH_USER_NAME_KEY,
  AUTH_API_KEY_KEY,
  AUTH_FOLDER_ID_KEY
]

const listeners = new Set<() => void>()

export function subscribeAuth(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (
      !event.key ||
      credentialKeys.includes(event.key) ||
      event.key === AUTH_REMEMBER_KEY
    )
      listener()
  }
  listeners.add(listener)
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

function storageFor(remember: boolean): Storage {
  try {
    return remember ? localStorage : sessionStorage
  } catch {
    return localStorage
  }
}

function readRemember(): boolean {
  try {
    return localStorage.getItem(AUTH_REMEMBER_KEY) !== 'false'
  } catch {
    return true
  }
}

export function normalizeFolderId(value: string): string {
  return (value || '').trim().toLowerCase()
}

/**
 * Хранит данные авторизации для функций ИИ. Ключ остаётся в браузере:
 * он передаётся только в заголовке запроса на локальный бэкенд и не
 * сохраняется на сервере.
 */
export class AuthStorage {
  private get _Storage(): Storage {
    return storageFor(this.Remember)
  }

  get UserName(): string {
    return new StorageValue<string>(
      AUTH_USER_NAME_KEY,
      '',
      this._Storage
    ).Val.trim()
  }

  get ApiKey(): string {
    return new StorageValue<string>(
      AUTH_API_KEY_KEY,
      '',
      this._Storage
    ).Val.trim()
  }

  get FolderId(): string {
    return normalizeFolderId(
      new StorageValue<string>(AUTH_FOLDER_ID_KEY, '', this._Storage).Val
    )
  }

  get Remember(): boolean {
    return readRemember()
  }

  get IsAuthorized(): boolean {
    return this.UserName.length > 0 && this.ApiKey.length > 0
  }

  get IsConfigured(): boolean {
    return this.IsAuthorized
  }

  Headers(): Record<string, string> {
    const headers: Record<string, string> = {}
    if (!this.ApiKey) return headers
    headers['X-AI-Api-Key'] = this.ApiKey
    if (this.FolderId) headers['X-AI-Folder-Id'] = this.FolderId
    return headers
  }

  Save(
    userName: string,
    apiKey: string,
    folderId = '',
    remember = true
  ): boolean {
    const normalizedUserName = userName.trim()
    const normalizedApiKey = apiKey.trim()
    const normalizedFolderId = normalizeFolderId(folderId)

    if (!normalizedUserName || !normalizedApiKey) {
      return false
    }

    const target = storageFor(remember)
    const other = storageFor(!remember)
    credentialKeys.forEach(key => other.removeItem(key))

    target.setItem(AUTH_USER_NAME_KEY, normalizedUserName)
    target.setItem(AUTH_API_KEY_KEY, normalizedApiKey)
    if (normalizedFolderId) {
      target.setItem(AUTH_FOLDER_ID_KEY, normalizedFolderId)
    } else {
      target.removeItem(AUTH_FOLDER_ID_KEY)
    }

    localStorage.setItem(AUTH_REMEMBER_KEY, String(remember))
    localStorage.setItem(AUTH_SCHEMA_KEY, AUTH_SCHEMA_VERSION)

    listeners.forEach(listener => listener())
    return true
  }

  Clear() {
    credentialKeys.forEach(key => {
      localStorage.removeItem(key)
      sessionStorage.removeItem(key)
    })
    localStorage.removeItem(AUTH_REMEMBER_KEY)
    localStorage.removeItem(AUTH_SCHEMA_KEY)
    listeners.forEach(listener => listener())
  }
}
