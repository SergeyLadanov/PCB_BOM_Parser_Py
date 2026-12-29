import React from 'react'
import { STORE_LABELS } from '../ts/chipdip'
import type { cartLines } from '../ts/cart'

export default function CartPreview({
  lines
}: {
  lines: ReturnType<typeof cartLines>
}) {
  if (!lines.length) return null
  return (
    <details
      className="border rounded p-3 my-3"
      data-bom-cart-v1={JSON.stringify(lines)}
    >
      <summary className="fw-semibold">
        Корзины магазинов · позиций {lines.length}
      </summary>
      <p className="my-2 small">
        Нажмите значок расширения «BOM Корзины» на панели браузера и проверьте
        список. Автодобавление доступно для «Чип и Дип», «Платана» и
        «Промэлектроники». Для остальных магазинов откройте карточки вручную.
      </p>
      {lines.some(line => line.alternative) && (
        <p className="text-warning-emphasis small">
          Одна позиция выбрана в нескольких магазинах. Уберите лишние варианты
          перед покупкой.
        </p>
      )}
      <div className="table-responsive">
        <table className="table table-sm align-middle mb-0">
          <thead>
            <tr>
              <th>Магазин</th>
              <th>Товар</th>
              <th>Нужно</th>
              <th>К заказу</th>
              <th>Проверка</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(line => (
              <tr key={line.store + line.url}>
                <td>{STORE_LABELS[line.store]}</td>
                <td>
                  <a href={line.url} target="_blank" rel="noreferrer">
                    {line.title}
                  </a>
                </td>
                <td>{line.requested}</td>
                <td>{line.quantity || '—'}</td>
                <td
                  className={
                    line.problem || line.review ? 'text-warning-emphasis' : ''
                  }
                >
                  {line.problem ||
                    (line.review ? 'Проверьте выбор' : 'В наличии')}
                  {line.alternative && ' · есть другой магазин'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}
