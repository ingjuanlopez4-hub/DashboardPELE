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
| `minimumOrderSize` | `orderMinSize` | En USDC según la documentación |
| `yesIndex` | `outcomes` | Sin Sí/No usa el primer resultado |

## Portafolio (`localStorage`, clave `pele-paper-v1`)

`cash`, `positions`, `orders`, `trades`, `decisions` y `equity`, siempre en USDC. La clave `pele-currency` solo cambia la presentación.
