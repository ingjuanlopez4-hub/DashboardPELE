# Tareas

`VERIFIED` exige evidencia reproducible. Cada prueba citada está en `tests/`.

| ID | P | Tarea | Depende | Estado | Criterio | Evidencia |
|---|---|---|---|---|---|---|
| T-01 | P0 | Motor de coste y valor esperado | — | VERIFIED | Resultados conocidos, sin doble spread | `finance.test.js` |
| T-02 | P0 | Simulación sin deriva artificial | — | VERIFIED | La media conserva el precio | `web-api.test.js`, `test_backtest_statistics.py` |
| T-03 | P0 | Prueba de significancia válida | — | VERIFIED | ~5 % de falsos positivos bajo H0 | `test_backtest_statistics.py` |
| T-04 | P0 | Backtest con bid/ask, comisión y Kelly | — | VERIFIED | Casos calculados a mano | `test_backtest_statistics.py` |
| T-05 | P0 | Informes sin afirmaciones fijas | T-03 | VERIFIED | Datos sintéticos nunca «viables» | `test_backtest_statistics.py` |
| T-06 | P0 | Simulación por defecto | — | VERIFIED | Real solo con `DRY_RUN=false` | `test_paper_mode.py` |
| T-07 | P1 | Suite Python reproducible | — | VERIFIED | Instalación limpia en CI | `.github/workflows/ci.yml` |
| T-10 | P1 | Portafolio simulado | T-01 | VERIFIED | Compra, venta, límite, resolución | `portfolio.test.js`, `e2e/` |
| T-11 | P1 | Límites de riesgo y estrés | T-10 | VERIFIED | Bloquean la operación | `finance.test.js`, `portfolio.test.js` |
| T-12 | P1 | Motor de decisión | T-01, T-11 | VERIFIED | Los seis estados alcanzables | `finance.test.js` |
| T-13 | P1 | Tres pantallas en español | T-12 | VERIFIED | Sin desbordes de 320 a 1280 px | `e2e/flow.e2e.js` |
| T-14 | P1 | Contratos reales de Polymarket | T-01 | VERIFIED | Libro, comisión, resolución | `PROGRESS.md`, 2026-12-28 |
| T-15 | P2 | Anualización por activo | — | VERIFIED | 365 cripto, ~252 bolsa | `finance-projection.test.ts` |
| T-16 | P2 | Importes en MXN | T-10 | IMPLEMENTED | Tipo real en el navegador | E2E sintético; en vivo Yahoo respondió 429 |
| T-20 | P1 | PostgreSQL y cuentas | proveedor | BLOCKED | Migraciones y aislamiento por usuario | — |
| T-21 | P1 | Historial de precios y libros | disco | VERIFIED | Serie con hora de la fuente | `test_history.py`, `web-api.test.js`, `flow.e2e.js`; descarga real de 80 mercados |
| T-22 | P1 | Backtest de cartera simultánea | T-21 | VERIFIED | Capital compartido entre mercados | `test_portfolio_backtest.py`; reproducción de 80 mercados reales |
| T-23 | P2 | Referencias simples y calibración | T-21 | TODO | Comparación fuera de muestra | — |
| T-24 | P2 | Champion/Challenger | T-23 | TODO | Cambio solo con evidencia | — |
| T-25 | P2 | Alertas por valor esperado y riesgo | T-20 | TODO | Sin duplicados | — |
| T-26 | P2 | Comparación y correlación de activos | — | TODO | Fechas y monedas alineadas | — |
| T-30 | P4 | Copiloto con OpenAI | clave | BLOCKED | Cita fuentes; PELE funciona sin él | — |
