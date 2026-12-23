import { StorageValue } from './StorageValue'

export interface AuthData {
  userName: string
  apiKey: string
}

export const AUTH_USER_NAME_KEY = 'ai_user_name'
export const AUTH_API_KEY_KEY = 'ai_api_key'

/**
 * Хранит данные авторизации для функций ИИ в localStorage браузера.
 * Токен не отправляется на сервер приложения и используется только
 * в запросах к выбранному провайдеру ИИ.
 */
export class AuthStorage {
  private _UserName: StorageValue<string>
  private _ApiKey: StorageValue<string>

  constructor() {
    this._UserName = new StorageValue<string>(AUTH_USER_NAME_KEY, '')
    this._ApiKey = new StorageValue<string>(AUTH_API_KEY_KEY, '')
  }

  get UserName(): string {
    return this._UserName.Val.trim()
  }

  get ApiKey(): string {
    return this._ApiKey.Val.trim()
  }

  get IsAuthorized(): boolean {
    return this.UserName.length > 0 && this.ApiKey.length > 0
  }

  Save(userName: string, apiKey: string): boolean {
    const normalizedUserName = userName.trim()
    const normalizedApiKey = apiKey.trim()

    if (!normalizedUserName || !normalizedApiKey) {
      return false
    }

    this._UserName.Val = normalizedUserName
    this._ApiKey.Val = normalizedApiKey

    return true
  }

  Clear() {
    this._UserName.Clear()
    this._ApiKey.Clear()
  }
}
