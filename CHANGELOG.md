# Cambios

## Sin publicar — 2026-12-28

### Corregido
- El retorno esperado restaba el spread dos veces.
- La simulación en log-odds empujaba todos los contratos hacia NO y fabricaba ventajas falsas.
- La prueba de significancia barajaba operaciones, lo que no cambia el Sharpe. Ahora es un bootstrap por bloques con corrección por número de pruebas.
- El whitepaper afirmaba significancia y viabilidad sin comprobarlas e inventaba la peor operación y la concentración.
- El backtest operaba al precio medio con comisión plana de 0,2 %, y calculaba mal Kelly en compras de NO.
- Las series mixtas se etiquetaban como históricas.
- El Sharpe usaba 252 días y omitía los días sin operaciones; los mercados de predicción abren 365.
- La proyección de Yahoo usaba 252 sesiones para todos los activos. Ahora las mide en la serie, y el horizonte son días naturales.
- `run_optimized_local.py` y `EjecutorOrdenes` enviaban órdenes reales por defecto. `--dry-run` no prevalecía sobre `DRY_RUN=false`.
- `entry_point.py live` abortaba al reinterpretar sus propios argumentos.
- Las firmas de órdenes llevaban un prefijo `0x0x`.
- Una instalación limpia fallaba: `eth-typing` 5 es incompatible con `web3` 6. También afectaba al `Dockerfile`.
- La política de seguridad bloqueaba las tipografías.

- El bot leía los libros al revés: tomaba los peores niveles por los mejores (0,01/0,995 en lugar de 0,944/0,945). Las filas guardadas antes se conservan, pero ya no se usan.
- La prueba estadística habría necesitado varios GB con miles de operaciones.
- El backtest recorría los mercados uno tras otro: el primero podía agotar el saldo y el resultado dependía del orden. Ahora es una sola cartera en el tiempo.
- La última posición de un mercado resuelto se ignoraba; ahora se cobra a su pago final.

- El portafolio olvidaba su máximo, reutilizaba la misma liquidez y ejecutaba órdenes límite contra libros antiguos.
- La orden mínima se comparaba en USDC; son contratos.
- El informe de aprendizaje solo afirma que superas al mercado si la diferencia es significativa.

### Añadido
- Historial de precios y libros: `scripts/history.py` y gráfico en el Analizador (`/api/history`).
- Centro de decisión, Analizador y Portafolio simulado.
- Ejecución contra el libro real, comisiones por mercado y límites de riesgo.
- Importes en USD o MXN con tipo de cambio fechado.
- Integración continua.

### Eliminado
- `run_backtest_aggregated` (sin uso) y el campo de «creencia personal», sustituido por el Analizador.
