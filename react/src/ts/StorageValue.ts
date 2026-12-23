export class StorageValue<T> {
  private Key: string = ''
  private Value: T
  private Storage: Storage

  constructor(key: string, init_value: T, storage: Storage = localStorage) {
    this.Key = key
    this.Value = init_value
    this.Storage = storage
  }

  get Val() {
    const Temp = this.Storage.getItem(this.Key)

    if (Temp) {
      if (typeof this.Value == 'number') {
        const parsed = Number(Temp)
        return isNaN(parsed) ? this.Value : (parsed as T)
      }

      if (typeof this.Value == 'string') {
        return Temp as T
      }

      if (typeof this.Value == 'boolean') {
        return (Temp === 'true') as T
      }
    }

    return this.Value
  }

  set Val(new_val: T) {
    this.Storage.setItem(this.Key, String(new_val))
  }

  Clear() {
    this.Storage.removeItem(this.Key)
  }
}
