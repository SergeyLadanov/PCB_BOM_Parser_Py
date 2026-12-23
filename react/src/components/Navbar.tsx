import React, { useEffect, useMemo, useState } from 'react'

import '../scss/styles.scss'
import '../css/offcanvas.css'
import '../css/index.css'
import { Dropdown } from 'bootstrap'
import { AuthStorage } from '../ts/auth'
import AuthModal from './AuthModal'

interface FormData {
  Version: string
  UserName: string
  ApiKey: string
  FolderId: string
  Remember: boolean
  IsAuthorized: boolean
}

interface FormController extends FormData {
  SetVersion: (value: string) => void
  SignIn: (
    userName: string,
    apiKey: string,
    folderId: string,
    remember: boolean
  ) => boolean
  SignOut: () => void
}

interface FormProps {
  form: FormController
}

export function useNavbar(): FormController {
  const auth = useMemo(() => new AuthStorage(), [])
  const [formState, setFormData] = useState<FormData>(() => ({
    Version: '',
    UserName: auth.UserName,
    ApiKey: auth.ApiKey,
    FolderId: auth.FolderId,
    Remember: auth.Remember,
    IsAuthorized: auth.IsAuthorized
  }))

  const Form: FormController = {
    ...formState,
    SetVersion: (value: string) =>
      setFormData(prev => ({ ...prev, Version: value })),
    SignIn: (
      userName: string,
      apiKey: string,
      folderId: string,
      remember: boolean
    ) => {
      if (!auth.Save(userName, apiKey, folderId, remember)) return false

      setFormData(prev => ({
        ...prev,
        UserName: auth.UserName,
        ApiKey: auth.ApiKey,
        FolderId: auth.FolderId,
        Remember: auth.Remember,
        IsAuthorized: auth.IsAuthorized
      }))

      return true
    },
    SignOut: () => {
      auth.Clear()
      setFormData(prev => ({
        ...prev,
        UserName: '',
        ApiKey: '',
        FolderId: '',
        Remember: true,
        IsAuthorized: false
      }))
    }
  }

  return Form
}

function ToogleOffcanvasClickHandler() {
  document.querySelector('.offcanvas-collapse').classList.toggle('open')
}

function ItemClickHandler(event: any) {
  document.querySelector('.active').classList.remove('active')
  event.target.classList.add('active')
  document.querySelector('.offcanvas-collapse').classList.remove('open')
}

function UserIcon() {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="16"
      height="16"
      fill="currentColor"
      className="bi"
      viewBox="0 0 16 16"
      aria-hidden="true"
    >
      <path d="M8 8a3 3 0 1 0 0-6 3 3 0 0 0 0 6m2-3a2 2 0 1 1-4 0 2 2 0 0 1 4 0m4 8c0 1-1 1-1 1H3s-1 0-1-1 1-4 6-4 6 3 6 4m-1-.004c-.001-.246-.154-.986-.832-1.664C11.516 10.68 10.289 10 8 10s-3.516.68-4.168 1.332c-.678.678-.83 1.418-.832 1.664z" />
    </svg>
  )
}

function GetUserInitials(name: string) {
  return name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map(part => part.charAt(0))
    .join('')
    .toUpperCase()
}

function Navbar({ form }: FormProps) {
  const [showAuthModal, SetShowAuthModal] = useState(false)

  useEffect(() => {
    // Activate dropdown
    document.querySelectorAll('[data-bs-toggle="dropdown"]').forEach(item => {
      Dropdown.getOrCreateInstance(item)
    })
  })

  const OnAuthSubmit = (
    userName: string,
    apiKey: string,
    folderId: string,
    remember: boolean
  ) => {
    if (form.SignIn(userName, apiKey, folderId, remember)) {
      SetShowAuthModal(false)
    }
  }

  return (
    <>
      <nav
        className="navbar navbar-expand-lg fixed-top navbar-dark bg-dark"
        aria-label="Main navigation"
      >
        <div className="container-fluid">
          <a className="navbar-brand" href="/">
            BOM Parser
          </a>
          <div className="d-flex align-items-center gap-3 ms-auto">
            <span
              id="version_container"
              className="navbar-text scrollbar-offset-correction"
            >
              {form.Version}
            </span>
            {form.IsAuthorized ? (
              <div className="dropdown">
                <button
                  className="navbar-auth-button dropdown-toggle"
                  type="button"
                  data-bs-toggle="dropdown"
                  aria-expanded="false"
                >
                  <span className="navbar-auth-avatar" aria-hidden="true">
                    {GetUserInitials(form.UserName)}
                  </span>
                  <span className="navbar-user-name">{form.UserName}</span>
                </button>
                <ul className="dropdown-menu dropdown-menu-end">
                  <li>
                    <span className="dropdown-item-text small text-body-secondary">
                      Ключ браузера
                    </span>
                  </li>
                  <li>
                    <hr className="dropdown-divider" />
                  </li>
                  <li>
                    <button
                      type="button"
                      className="dropdown-item"
                      onClick={() => SetShowAuthModal(true)}
                    >
                      Сменить API-ключ
                    </button>
                  </li>
                  <li>
                    <hr className="dropdown-divider" />
                  </li>
                  <li>
                    <button
                      type="button"
                      className="dropdown-item text-danger"
                      onClick={form.SignOut}
                    >
                      Выйти
                    </button>
                  </li>
                </ul>
              </div>
            ) : (
              <button
                type="button"
                className="navbar-auth-button"
                onClick={() => SetShowAuthModal(true)}
              >
                <span className="navbar-auth-avatar" aria-hidden="true">
                  <UserIcon />
                </span>
                <span>Войти</span>
              </button>
            )}
          </div>
        </div>
      </nav>
      <AuthModal
        show={showAuthModal}
        initialUserName={form.UserName}
        initialApiKey={form.ApiKey}
        initialFolderId={form.FolderId}
        initialRemember={form.Remember}
        onHide={() => SetShowAuthModal(false)}
        onSubmit={OnAuthSubmit}
      />
    </>
  )
}

export default Navbar
