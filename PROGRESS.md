# Progreso

**Fecha:** 2026-12-28 · **Rama:** `claude/trusting-brown-xsqcok` (sin fusionar)

- **Objetivo actual:** que las cifras y decisiones de PELE sean correctas y verificables.
- **Fase activa:** P0 (integridad financiera) cerrada en los hallazgos conocidos. Historial de precios y libros disponible (P1).
- **Última tarea verificada:** T-21, historial de precios y libros.
- **Archivos modificados:** `git diff --stat 1b570c0..HEAD`.

## Pruebas (2026-12-28)

| Comprobación | Resultado |
|---|---|
| `npm run typecheck` | Sin errores |
| `npm run test:web` | 70 pasan |
| `npm run test:e2e` | 4 pasan: 1280, 820, Pixel 7 y 320 px |
| `python -m pytest tests` | 610 pasan, 1 omitida (`prometheus_client` no instalado) |
| `python whitepaper.py --test` | Termina bien con 400 operaciones sintéticas |
| Datos vivos de Polymarket | 50 mercados leídos, 30/30 libros coinciden con Gamma, 30/30 resoluciones leídas |
| Historial real | 80 mercados y 65 226 precios descargados tres veces con el mismo resultado; grabación de libros y parada limpia |
| Backtest con datos reales | La estrategia pierde: ver `docs/BACKTESTING.md` |
| Yahoo con datos vivos | Respuesta real de MXN=X procesada; desde el servidor de desarrollo la mayoría de las llamadas recibieron 429 |

Al empezar, la suite Python no arrancaba; con las dependencias completas fallaban 183 pruebas.

## Errores pendientes

Ver `docs/KNOWN_ISSUES.md`.

## Bloqueos reales

- **T-20 PostgreSQL:** requiere que elijas proveedor y crees la cuenta.
- **T-30 Copiloto:** requiere una clave de OpenAI y aceptar su coste.

## Próxima tarea

T-22: backtest de cartera con capital compartido entre mercados.
