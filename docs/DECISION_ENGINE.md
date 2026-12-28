# Motor de decisión

Reglas deterministas en `web/assets/decision.js`, evaluadas en este orden:

| Estado | Condición |
|---|---|
| `INSUFFICIENT_DATA` | Falta libro, comisión o un lado, o el libro supera 60 s |
| `WATCH` | No has dado una probabilidad propia |
| `REJECT` | Valor esperado neto no positivo |
| `RISK_BLOCKED` | Supera un límite o no llega a la orden mínima |
| `WAIT` | Spread, deslizamiento o salida caros, ejecución parcial, o la ventaja no resiste tu margen |
| `ANALYZE` | Resiste costes y margen |

`ANALYZE` no significa «compra»: depende de que tu estimación sea correcta. PELE no tiene un modelo propio validado y lo muestra como «Sin dato». Los que se han probado no superan al precio del mercado: ver `MODEL_VALIDATION.md`.

## Bot simulado

Cada fuente da una probabilidad de que el contrato pague; la que no tiene opinión toma el precio del mercado. Exige dos fuentes con opinión en la misma dirección y una ventaja positiva después de spread y comisión. Monte Carlo no vota. Sin noticias ni señal externa se abstiene.
