import React, { useEffect, useRef, useState } from 'react'
import { Modal } from 'bootstrap'
import { FOLDER_ID_PATTERN, normalizeFolderId } from '../ts/auth'
import { AI_STATUS_URL, AI_VERIFY_URL } from '../ts/chipdip'

interface AuthModalProps {
  show: boolean
  initialUserName: string
  initialApiKey: string
  initialFolderId: string
  initialRemember: boolean
  onHide: () => void
  onSubmit: (
    userName: string,
    apiKey: string,
    folderId: string,
    remember: boolean
  ) => void
}

function AuthModal({
  show,
  initialUserName,
  initialApiKey,
  initialFolderId,
  initialRemember,
  onHide,
  onSubmit
}: AuthModalProps) {
  const modalRef = useRef<HTMLDivElement>(null)
  const modalInstance = useRef<Modal | null>(null)
  const [userName, setUserName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [folderId, setFolderId] = useState('')
  const [remember, setRemember] = useState(true)
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState('')
  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null)

  useEffect(() => {
    if (!show) return
    fetch(AI_STATUS_URL)
      .then(response => response.json())
      .then(data => setServerConfigured(!!data.server_configured))
      .catch(() => setServerConfigured(null))
  }, [show])

  useEffect(() => {
    const element = modalRef.current
    if (!element) return

    const instance = new Modal(element)
    const handleHidden = () => onHide()

    modalInstance.current = instance
    element.addEventListener('hidden.bs.modal', handleHidden)

    return () => {
      element.removeEventListener('hidden.bs.modal', handleHidden)
      instance.dispose()
      modalInstance.current = null
    }
  }, [])

  useEffect(() => {
    if (!show) {
      modalInstance.current?.hide()
      return
    }

    setUserName(initialUserName)
    setApiKey(initialApiKey)
    setFolderId(initialFolderId)
    setRemember(initialRemember)
    setError('')
    setCheckResult('')
    modalInstance.current?.show()
  }, [show])

  const HandleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (!userName.trim() || !apiKey.trim()) {
      setError('Укажите имя и API-ключ.')
      return
    }

    setError('')
    onSubmit(
      userName.trim(),
      apiKey.trim(),
      normalizeFolderId(folderId),
      remember
    )
  }

  const HandleVerify = async () => {
    if (!apiKey.trim()) {
      setError('Укажите API-ключ для проверки.')
      return
    }

    setChecking(true)
    setError('')
    setCheckResult('')
    try {
      const response = await fetch(AI_VERIFY_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-AI-Api-Key': apiKey.trim(),
          ...(normalizeFolderId(folderId)
            ? { 'X-AI-Folder-Id': normalizeFolderId(folderId) }
            : {})
        },
        body: '{}'
      })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        throw new Error(data.error || 'Ключ не принят сервером.')
      }
      setCheckResult(
        'Ключ работает. Модель: ' + (data.model || 'Yandex AI Studio') + '.'
      )
    } catch (err) {
      setError(
        (err as Error).message === 'Failed to fetch'
          ? 'Нет связи с сервером. Проверьте, что парсер запущен.'
          : (err as Error).message
      )
    } finally {
      setChecking(false)
    }
  }

  const folderHint =
    folderId.trim() && !FOLDER_ID_PATTERN.test(normalizeFolderId(folderId))
      ? 'Обычно folder ID состоит из 20 строчных букв и цифр.'
      : 'Необязательно, если каталог задан на сервере. Значение хранится только в этом браузере.'

  return (
    <div
      className="modal fade"
      ref={modalRef}
      tabIndex={-1}
      aria-labelledby="authModalLabel"
      aria-hidden="true"
      style={{ zIndex: 1500 }}
    >
      <div className="modal-dialog modal-dialog-centered">
        <div className="modal-content">
          <form onSubmit={HandleSubmit}>
            <div className="modal-header">
              <h1 className="modal-title fs-5" id="authModalLabel">
                Вход для функций ИИ
              </h1>
              <button
                type="button"
                className="btn-close"
                aria-label="Закрыть"
                onClick={() => modalInstance.current?.hide()}
              ></button>
            </div>
            <div className="modal-body">
              <div className="small text-body-secondary mb-3">
                Статус:{' '}
                {apiKey.trim()
                  ? 'Ключ браузера'
                  : serverConfigured
                    ? 'Ключ сервера'
                    : 'Не настроено'}
              </div>
              <div className="mb-3">
                <label htmlFor="auth-user-name" className="form-label">
                  Имя
                </label>
                <input
                  id="auth-user-name"
                  type="text"
                  className="form-control"
                  value={userName}
                  onChange={event => setUserName(event.target.value)}
                  autoComplete="username"
                  maxLength={100}
                  autoFocus
                  required
                />
              </div>
              <div className="mb-3">
                <label htmlFor="auth-api-key" className="form-label">
                  API-ключ ИИ
                </label>
                <input
                  id="auth-api-key"
                  type="password"
                  className="form-control"
                  value={apiKey}
                  onChange={event => {
                    setApiKey(event.target.value)
                    setCheckResult('')
                  }}
                  autoComplete="off"
                  maxLength={500}
                  required
                />
              </div>
              <div className="mb-3">
                <label htmlFor="auth-folder-id" className="form-label">
                  Каталог (folder ID)
                </label>
                <input
                  id="auth-folder-id"
                  type="text"
                  className="form-control"
                  value={folderId}
                  onChange={event => {
                    setFolderId(event.target.value)
                    setCheckResult('')
                  }}
                  autoComplete="off"
                  maxLength={100}
                />
                <div className="form-text">{folderHint}</div>
              </div>
              <div className="form-check mb-3">
                <input
                  id="auth-remember"
                  type="checkbox"
                  className="form-check-input"
                  checked={remember}
                  onChange={event => setRemember(event.target.checked)}
                />
                <label htmlFor="auth-remember" className="form-check-label">
                  Запомнить в этом браузере
                </label>
                <div className="form-text">
                  Без этой отметки ключ хранится до закрытия вкладки.
                </div>
              </div>
              {error && (
                <div className="alert alert-danger py-2 mb-0" role="alert">
                  {error}
                </div>
              )}
              {checkResult && (
                <div className="alert alert-success py-2 mb-0" role="status">
                  {checkResult}
                </div>
              )}
            </div>
            <div className="modal-footer">
              <button
                type="button"
                className="btn btn-outline-primary me-auto"
                disabled={checking}
                onClick={HandleVerify}
              >
                {checking ? 'Проверка…' : 'Проверить'}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => modalInstance.current?.hide()}
              >
                Отмена
              </button>
              <button type="submit" className="btn btn-primary">
                Войти
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}

export default AuthModal
