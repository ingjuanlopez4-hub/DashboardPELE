# Progreso

**Fecha:** 2026-12-28 · **Rama:** `claude/affectionate-dirac-rwy185` (sin fusionar)

- **Objetivo actual:** que las cifras y decisiones de PELE sean correctas y verificables.
- **Fase activa:** P0 (integridad financiera) cerrada en simulación, incluido el bot. Quedan fallos del modo real, que no se usa. Fases 4 y 11 hechas.
- **Última tarea verificada:** T-25, avisos por valor esperado y riesgo. Antes, T-31 a T-33 (señal, órdenes y Kelly), T-23, T-24 y T-26.
- **Archivos modificados:** `git diff --stat 942e1b9..HEAD`.

## Pruebas (2026-12-28)

| Comprobación | Resultado |
|---|---|
| `npm run typecheck` | Sin errores |
| `npm run test:web` | 84 pasan |
| `npm run test:e2e` | 4 pasan: 1280, 820, Pixel 7 y 320 px |
| `python -m pytest tests` | 653 pasan, 1 omitida (`prometheus_client` no instalado) |
| `python whitepaper.py --test` | Termina bien con 400 operaciones sintéticas |
| Datos vivos de Polymarket | 50 mercados leídos, 30/30 libros coinciden con Gamma, 30/30 resoluciones leídas |
| Historial real | 80 mercados y 65 226 precios descargados tres veces con el mismo resultado; grabación de libros y parada limpia |
| Backtest con datos reales | La cartera se agota, también con Kelly corregido: ver `docs/BACKTESTING.md` |
| Modelos frente al precio | 1 492 mercados resueltos; ninguno supera al mercado: ver `docs/MODEL_VALIDATION.md` |
| Yahoo con datos vivos | Respuesta real de MXN=X procesada; desde el servidor de desarrollo la mayoría de las llamadas recibieron 429. `/api/compare` no se ha probado con datos vivos |

Al empezar, la suite Python no arrancaba; con las dependencias completas fallaban 183 pruebas.

## Errores pendientes

Ver `docs/KNOWN_ISSUES.md`.

## Bloqueos reales

- **T-20 PostgreSQL:** requiere que elijas proveedor y crees la cuenta.
- **T-30 Copiloto:** requiere una clave de OpenAI y aceptar su coste.

## Próxima tarea

T-34: que las órdenes límite pendientes respeten los límites de pérdida.
