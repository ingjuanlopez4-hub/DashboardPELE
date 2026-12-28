# Diccionario de datos

| Origen | Significado | Ejemplos |
|---|---|---|
| OBSERVED | Leído de la fuente | Bid, ask, volumen, comisión |
| DERIVED | Calculado con datos observados | Probabilidad implícita, deslizamiento |
| PREDICTED | Estimación | Tu probabilidad |
| SIMULATED | Operación sin dinero | Todo el portafolio |
| SYNTHETIC | Generado al azar | Respaldo del backtest, pruebas |

## Mercado (`/api/markets`)

| Campo | Fuente en Gamma | Nota |
|---|---|---|
| `fees` | `feesEnabled`, `feeSchedule` | Sin publicar no equivale a gratis |
| `resolution` | `umaResolutionStatus` (v1), `resolutionStatus` (v2) | Pagos entre 0 y 1 que suman 1 |
| `category` | `tags` | Tema amplio; si falta, palabras clave |
| `minimumOrderSize` | `orderMinSize` | En contratos, según la documentación del CLOB |
| `tickSize` | `orderPriceMinTickSize` | Paso mínimo del precio límite |
| `yesIndex` | `outcomes` | Sin Sí/No usa el primer resultado |

## Portafolio (`localStorage`, clave `pele-paper-v1`)

`cash`, `positions`, `orders`, `trades`, `decisions` y `equity`, siempre en USDC. La clave `pele-currency` solo cambia la presentación. `pele-decision-alerts-v1` guarda los avisos y las condiciones activas.

## Historial (SQLite, tabla `orderbook_snapshots`)

| Campo | Significado |
|---|---|
| `source` | `prices_history` (serie pública, sin compra ni venta) o `clob_book` (libro observado). Vacío: filas antiguas con precios erróneos, que no se usan |
| `snapshot_time` | UTC. Inicio del intervalo en los precios; momento de la observación en los libros |
| `source_time` | Último cambio del libro según Polymarket |
| `resolution_seconds` | Ancho del intervalo; vacío en los libros |
| `bids`, `asks` | Hasta 20 niveles, del mejor al peor |

`settlements` guarda el pago final de cada contrato. Una reproducción usa una sola serie: los libros si hay al menos 30, y si no los precios.

`model_evaluations` guarda cada comparación de modelos y `model_champions` cada cambio del modelo de referencia, con su evidencia. Solo se añaden filas.
