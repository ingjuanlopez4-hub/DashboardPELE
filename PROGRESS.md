# Progreso

**Fecha:** 2026-12-28 · **Rama:** `claude/trusting-brown-xsqcok` (sin fusionar)

- **Objetivo actual:** que las cifras y decisiones de PELE sean correctas y verificables.
- **Fase activa:** P0 (integridad financiera) cerrada en los hallazgos conocidos. Siguiente: persistencia e historial (P1).
- **Última tarea verificada:** T-14, contratos reales de Polymarket.
- **Archivos modificados:** `git diff --stat 1b570c0..HEAD`.

## Pruebas (2026-12-28)

| Comprobación | Resultado |
|---|---|
| `npm run typecheck` | Sin errores |
| `npm run test:web` | 68 pasan |
| `npm run test:e2e` | 4 pasan: 1280, 820, Pixel 7 y 320 px |
| `python -m pytest tests` | 599 pasan, 1 omitida (`prometheus_client` no instalado) |
| `python whitepaper.py --test` | Termina bien con 400 operaciones sintéticas |
| Datos vivos de Polymarket | 50 mercados leídos, 30/30 libros coinciden con Gamma, 30/30 resoluciones leídas |
| Yahoo con datos vivos | Respuesta real de MXN=X procesada; desde el servidor de desarrollo la mayoría de las llamadas recibieron 429 |

Al empezar, la suite Python no arrancaba; con las dependencias completas fallaban 183 pruebas.

## Errores pendientes

Ver `docs/KNOWN_ISSUES.md`.

## Bloqueos reales

- **T-20 PostgreSQL:** requiere que elijas proveedor y crees la cuenta.
- **T-30 Copiloto:** requiere una clave de OpenAI y aceptar su coste.

## Próxima tarea

T-21: guardar el historial de precios y libros. Sin él no hay backtest honesto.
