const assert = require('node:assert/strict')
const { test, beforeEach } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
const path = require('node:path')

const storage = new Map()
const session = new Map()
function memoryStorage(target) {
  return {
    getItem: key => (target.has(key) ? target.get(key) : null),
    setItem: (key, value) => target.set(key, String(value)),
    removeItem: key => target.delete(key),
    clear: () => target.clear()
  }
}
global.localStorage = memoryStorage(storage)
global.sessionStorage = memoryStorage(session)

const cache = new Map()
function loadModule(relativePath, dependencies = {}) {
  const filePath = path.join(__dirname, '..', 'src', 'ts', relativePath)
  if (cache.has(filePath)) return cache.get(filePath)

  const source = fs.readFileSync(filePath, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020
    }
  })
  const module = { exports: {} }
  new Function('exports', 'require', compiled.outputText)(
    module.exports,
    request => {
      if (!(request in dependencies)) {
        throw new Error(`Unexpected import: ${request}`)
      }
      return dependencies[request]
    }
  )
  cache.set(filePath, module.exports)
  return module.exports
}

const storageValueModule = loadModule('StorageValue.ts')
const {
  AuthStorage,
  subscribeAuth,
  AUTH_USER_NAME_KEY,
  AUTH_API_KEY_KEY,
  AUTH_FOLDER_ID_KEY,
  AUTH_REMEMBER_KEY,
  normalizeFolderId
} = loadModule('auth.ts', { './StorageValue': storageValueModule })

beforeEach(() => {
  storage.clear()
  session.clear()
})

test('new storage is not authorized and remembers by default', () => {
  const auth = new AuthStorage()
  assert.equal(auth.IsAuthorized, false)
  assert.equal(auth.UserName, '')
  assert.equal(auth.ApiKey, '')
  assert.equal(auth.FolderId, '')
  assert.equal(auth.Remember, true)
  assert.deepEqual(auth.Headers(), {})
})

test('saving trims values, persists them and authorizes', () => {
  const auth = new AuthStorage()
  assert.equal(
    auth.Save('  Иван  ', '  secret-token  ', ' FOLDERID0000000000000 '),
    true
  )
  assert.equal(auth.IsAuthorized, true)
  assert.equal(auth.UserName, 'Иван')
  assert.equal(auth.ApiKey, 'secret-token')
  assert.equal(auth.FolderId, 'folderid0000000000000')
  assert.equal(normalizeFolderId(' ABC '), 'abc')
  assert.equal(storage.get(AUTH_USER_NAME_KEY), 'Иван')
  assert.equal(storage.get(AUTH_API_KEY_KEY), 'secret-token')
  assert.equal(storage.get(AUTH_FOLDER_ID_KEY), 'folderid0000000000000')
  assert.deepEqual(auth.Headers(), {
    'X-AI-Api-Key': 'secret-token',
    'X-AI-Folder-Id': 'folderid0000000000000'
  })

  const restored = new AuthStorage()
  assert.equal(restored.IsAuthorized, true)
  assert.equal(restored.UserName, 'Иван')
  assert.equal(restored.ApiKey, 'secret-token')
  assert.equal(restored.FolderId, 'folderid0000000000000')
})

test('folder id is optional and is not sent without a key', () => {
  const auth = new AuthStorage()
  auth.Save('Иван', 'secret-token')
  assert.equal(auth.FolderId, '')
  assert.deepEqual(auth.Headers(), { 'X-AI-Api-Key': 'secret-token' })

  auth.Clear()
  localStorage.setItem(AUTH_FOLDER_ID_KEY, 'folder')
  assert.deepEqual(auth.Headers(), {})
})

test('session-only mode keeps credentials out of localStorage', () => {
  const auth = new AuthStorage()
  auth.Save('Иван', 'secret-token', '', false)

  assert.equal(auth.Remember, false)
  assert.equal(auth.UserName, 'Иван')
  assert.equal(auth.ApiKey, 'secret-token')
  assert.equal(session.get(AUTH_USER_NAME_KEY), 'Иван')
  assert.equal(session.get(AUTH_API_KEY_KEY), 'secret-token')
  assert.equal(storage.has(AUTH_USER_NAME_KEY), false)
  assert.equal(storage.has(AUTH_API_KEY_KEY), false)
  assert.equal(storage.get(AUTH_REMEMBER_KEY), 'false')

  const restored = new AuthStorage()
  assert.equal(restored.UserName, 'Иван')
  assert.equal(restored.ApiKey, 'secret-token')
})

test('switching back to remember mode clears the other storage', () => {
  const auth = new AuthStorage()
  auth.Save('Иван', 'secret-token', '', false)
  auth.Save('Иван', 'new-token', '', true)

  assert.equal(session.size, 0)
  assert.equal(storage.get(AUTH_API_KEY_KEY), 'new-token')
  assert.equal(auth.ApiKey, 'new-token')
})

test('empty values are rejected and do not overwrite saved data', () => {
  const auth = new AuthStorage()
  auth.Save('Иван', 'secret-token')

  assert.equal(auth.Save('', 'new-token'), false)
  assert.equal(auth.Save('Иван', '   '), false)
  assert.equal(auth.UserName, 'Иван')
  assert.equal(auth.ApiKey, 'secret-token')
})

test('storage with only one field is not authorized', () => {
  localStorage.setItem(AUTH_USER_NAME_KEY, 'Иван')

  const auth = new AuthStorage()
  assert.equal(auth.IsAuthorized, false)
})

test('clear removes saved credentials from both storages', () => {
  const auth = new AuthStorage()
  auth.Save('Иван', 'secret-token', 'folder')
  auth.Save('Иван', 'secret-token', '', false)
  auth.Clear()

  assert.equal(auth.IsAuthorized, false)
  assert.equal(auth.UserName, '')
  assert.equal(auth.ApiKey, '')
  assert.equal(auth.FolderId, '')
  assert.equal(storage.size, 0)
  assert.equal(session.size, 0)
})

test('auth changes notify subscribers and stop pending work', () => {
  global.window = new EventTarget()
  const auth = new AuthStorage()
  const task = new AbortController()
  const keys = []
  const unsubscribe = subscribeAuth(() => {
    keys.push(auth.ApiKey)
    task.abort()
  })
  auth.Save('User', 'first')
  assert.ok(task.signal.aborted)
  auth.Save('User', 'second')
  auth.Clear()
  unsubscribe()
  auth.Save('User', 'third')
  assert.deepEqual(keys, ['first', 'second', ''])
})
