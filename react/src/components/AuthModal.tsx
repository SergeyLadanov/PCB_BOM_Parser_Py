import React, { useEffect, useRef, useState } from 'react'
import { Modal } from 'bootstrap'

interface AuthModalProps {
  show: boolean
  initialUserName: string
  initialApiKey: string
  onHide: () => void
  onSubmit: (userName: string, apiKey: string) => void
}

function AuthModal({
  show,
  initialUserName,
  initialApiKey,
  onHide,
  onSubmit
}: AuthModalProps) {
  const modalRef = useRef<HTMLDivElement>(null)
  const modalInstance = useRef<Modal | null>(null)
  const [userName, setUserName] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [error, setError] = useState('')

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
    setError('')
    modalInstance.current?.show()
  }, [show])

  const HandleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (!userName.trim() || !apiKey.trim()) {
      setError('Укажите имя и API-ключ.')
      return
    }

    setError('')
    onSubmit(userName.trim(), apiKey.trim())
  }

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
                  onChange={event => setApiKey(event.target.value)}
                  autoComplete="off"
                  maxLength={500}
                  required
                />
                <div className="form-text">
                  Ключ хранится только в этом браузере и будет использоваться
                  для запросов к ИИ.
                </div>
              </div>
              {error && (
                <div className="alert alert-danger py-2 mb-0" role="alert">
                  {error}
                </div>
              )}
            </div>
            <div className="modal-footer">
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
