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
| T-16 | P2 | Importes en MXN | T-10 | VERIFIED | Tipo real en el navegador | `flow.e2e.js`; tipo real de 19,88 en el navegador, 2026-12-28 |
| T-20 | P1 | PostgreSQL y cuentas | proveedor | BLOCKED | Migraciones y aislamiento por usuario | — |
| T-21 | P1 | Historial de precios y libros | disco | VERIFIED | Serie con hora de la fuente | `test_history.py`, `web-api.test.js`, `flow.e2e.js`; descarga real de 80 mercados |
| T-22 | P1 | Backtest de cartera simultánea | T-21 | VERIFIED | Capital compartido entre mercados | `test_portfolio_backtest.py`; reproducción de 80 mercados reales |
| T-23 | P2 | Referencias simples y calibración | T-21 | VERIFIED | Comparación fuera de muestra | `test_calibration.py`; 1 492 mercados reales |
| T-24 | P2 | Champion/Challenger | T-23 | VERIFIED | Cambio solo con evidencia | `test_calibration.py`; rechazo con datos reales |
| T-25 | P2 | Alertas por valor esperado y riesgo, en el navegador | — | VERIFIED | Sin duplicados | `alerts.test.js`, `flow.e2e.js` |
| T-26 | P2 | Comparación y correlación de activos | — | VERIFIED | Fechas y monedas alineadas | `asset-comparison.test.ts`, `flow.e2e.js`; datos reales en USD, MXN y GBP |
| T-31 | P0 | Señal del bot: ventaja contra el precio, sin titulares inventados ni votos de ruido | — | VERIFIED | Casos calculados a mano; se abstiene sin información | `test_bot_decisions.py` |
| T-32 | P0 | Órdenes del bot: contrato, tamaño y precio límite | T-31 | VERIFIED | Compra el contrato contrario al apostar en contra | `test_bot_decisions.py` |
| T-33 | P0 | Kelly del backtest con la probabilidad del contrato | T-22 | VERIFIED | Casos calculados a mano | `test_backtest_statistics.py`; 80 mercados reales |
| T-34 | P1 | Las órdenes límite pendientes respetan los límites de pérdida | T-11 | VERIFIED | No compran con las compras bloqueadas | `correlation.test.js`, `flow.e2e.js` |
| T-35 | P2 | Posiciones de eventos distintos que se mueven juntas | T-21 | VERIFIED | Caso calculado a mano; sin datos no hay cifra | `correlation.test.js`, `flow.e2e.js`; 24 mercados reales |
| T-36 | P2 | Comprobar los contratos de las fuentes | — | VERIFIED | Un cambio falla; una fuente caída se declara | `check-sources.test.js`; 16 comprobaciones reales correctas |
| T-37 | P1 | Pérdida diaria y stop-loss del bot en modo real (A-30, A-31) | autorización | BLOCKED | Comprobado con órdenes reales | No afecta a la simulación |
| T-38 | P2 | Importar la copia de seguridad del portafolio | T-10 | VERIFIED | Solo entra si sus operaciones cuadran | `portfolio.test.js`, `flow.e2e.js` |
| T-39 | P0 | El máximo del patrimonio no se olvida y la caída actual cuenta antes de ejecutar órdenes | T-11 | VERIFIED | Casos calculados a mano | `portfolio.test.js` |
| T-40 | P0 | La liquidez ya tomada no se vuelve a usar | T-10 | VERIFIED | Vender no aumenta el patrimonio | `portfolio.test.js`, `flow.e2e.js` |
| T-41 | P0 | Las órdenes límite no se ejecutan contra libros antiguos ni cuentan con compras superiores a su precio | T-10 | VERIFIED | Libro de 60 s como máximo | `portfolio.test.js`, `finance.test.js` |
| T-42 | P1 | Orden mínima en contratos y precio límite según el tick | T-14 | VERIFIED | Igual que la documentación oficial | `finance.test.js`, `portfolio.test.js`; `check:sources` |
| T-43 | P1 | «Aciertas más que el mercado» exige significancia, por evento | T-10 | VERIFIED | Intervalo del 95 % | `portfolio.test.js` |
| T-44 | P1 | Vender una posición en partes es una sola pérdida seguida | T-11 | VERIFIED | Casos calculados a mano | `portfolio.test.js` |
| T-45 | P1 | Exposición del bot por mercado, sin órdenes fallidas | T-32 | VERIFIED | Caso calculado a mano | `test_bot_decisions.py` |
| T-46 | P3 | Pruebas de carga | T-10 | VERIFIED | 20 000 operaciones en menos de 2 s; 300 libros simultáneos | `load.test.js` |
| T-47 | P1 | La suite de Python siempre termina | T-07 | VERIFIED | Ninguna conexión abierta entre pruebas | `conftest.py`; bloqueo reproducido antes del arreglo |
| T-30 | P4 | Copiloto con OpenAI | clave | BLOCKED | Cita fuentes; PELE funciona sin él | — |
