# Guía para agentes y desarrolladores

Lee `PROGRESS.md` y `docs/TASKS.md` antes de empezar. `PELE_MASTER_PROMPT.md` contiene el encargo completo.

## Reglas que no se negocian

- Todo es simulado salvo `DRY_RUN=false` explícito. Nunca lo actives ni conectes una billetera sin autorización.
- `main` se despliega solo en producción (web oficial: `dashboard-pele.vercel.app`). Trabaja en una rama; no hagas merge sin permiso.
- Un dato ausente es `null` con su motivo. Nunca cero, ni un valor supuesto sin etiquetar.
- El ask ya contiene el spread: no lo restes otra vez.
- No presentes datos sintéticos o simulados como rendimiento histórico.
- Un cambio financiero necesita una prueba con resultado conocido calculado a mano.
- No borres ni omitas pruebas para que la suite pase.

## Mapa

| Ruta | Contenido |
|---|---|
| `web/assets/finance.js` | Costes, comisiones, ejecución contra el libro y valor esperado |
| `web/assets/decision.js` | Motor de decisión, límites de riesgo y sensibilidad |
| `web/assets/portfolio.js` | Libro contable simulado, liquidación y métricas |
| `web/assets/alerts.js`, `correlation.js` | Avisos por valor esperado y riesgo; posiciones que se mueven juntas |
| `web/assets/desk.js` | Las tres pantallas |
| `serverless/`, `api/` | Clientes de Gamma, CLOB y Yahoo |
| `src/analytics/statistics.py` | Estadística común de los backtests |
| `src/analytics/calibration.py`, `scripts/history.py` | Modelos frente al precio, Champion/Challenger e historial |
| `src/whitepaper/`, `whitepaper.py` | Backtest e informes |
| `src/live/`, `ejecucion.py` | Bot; simulado por defecto |

## Verificación

```bash
npm ci && npm run typecheck && npm run test:web
npm run test:e2e        # necesita playwright y Chromium
python -m pytest tests -q
```

Las pruebas del navegador usan respuestas sintéticas: prueban la aplicación, no los contratos de los proveedores. Si cambias `serverless/`, ejecuta también `npm run check:sources`.
