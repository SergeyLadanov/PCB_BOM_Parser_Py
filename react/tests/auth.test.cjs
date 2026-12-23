const assert = require('node:assert/strict')
const { test, beforeEach } = require('node:test')
const fs = require('node:fs')
const ts = require('typescript')
const path = require('node:path')

const storage = new Map()
global.localStorage = {
  getItem: key => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: key => storage.delete(key),
  clear: () => storage.clear()
}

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
const { AuthStorage, AUTH_USER_NAME_KEY, AUTH_API_KEY_KEY } = loadModule(
  'auth.ts',
  { './StorageValue': storageValueModule }
)

beforeEach(() => storage.clear())

test('new storage is not authorized', () => {
  const auth = new AuthStorage()
  assert.equal(auth.IsAuthorized, false)
  assert.equal(auth.UserName, '')
  assert.equal(auth.ApiKey, '')
})

test('saving trims values, persists them and authorizes', () => {
  const auth = new AuthStorage()
  assert.equal(auth.Save('  Иван  ', '  secret-token  '), true)
  assert.equal(auth.IsAuthorized, true)
  assert.equal(auth.UserName, 'Иван')
  assert.equal(auth.ApiKey, 'secret-token')
  assert.equal(storage.get(AUTH_USER_NAME_KEY), 'Иван')
  assert.equal(storage.get(AUTH_API_KEY_KEY), 'secret-token')

  const restored = new AuthStorage()
  assert.equal(restored.IsAuthorized, true)
  assert.equal(restored.UserName, 'Иван')
  assert.equal(restored.ApiKey, 'secret-token')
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

test('clear removes saved credentials', () => {
  const auth = new AuthStorage()
  auth.Save('Иван', 'secret-token')
  auth.Clear()

  assert.equal(auth.IsAuthorized, false)
  assert.equal(auth.UserName, '')
  assert.equal(auth.ApiKey, '')
  assert.equal(storage.size, 0)
})
