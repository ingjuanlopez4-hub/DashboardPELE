# Progreso

**Fecha:** 2026-12-28 · **Rama:** `claude/affectionate-dirac-rwy185`, fusionada en `main` hasta `df901e1`

- **Objetivo actual:** que las cifras y decisiones de PELE sean correctas y verificables.
- **Fase activa:** P0 (integridad financiera) cerrada en simulación, incluido el bot. Quedan fallos del modo real, que no se usa. Fases 4 y 11 hechas.
- **Última tarea verificada:** T-38, importar la copia de seguridad. En esta sesión también T-16, T-23 a T-26 y T-31 a T-36.
- **Archivos modificados:** `git diff --stat 942e1b9..HEAD`.

## Pruebas (2026-12-28)

| Comprobación | Resultado |
|---|---|
| `npm run typecheck` | Sin errores |
| `npm run test:web` | 92 pasan |
| `npm run test:e2e` | 4 pasan: 1280, 820, Pixel 7 y 320 px |
| `python -m pytest tests` | 653 pasan, 1 omitida (`prometheus_client` no instalado) |
| `python whitepaper.py --test` | Termina bien con 400 operaciones sintéticas |
| Datos vivos de Polymarket | 50 mercados leídos, 30/30 libros coinciden con Gamma, 30/30 resoluciones leídas |
| Historial real | 80 mercados y 65 226 precios descargados tres veces con el mismo resultado; grabación de libros y parada limpia |
| Backtest con datos reales | La cartera se agota, también con Kelly corregido: ver `docs/BACKTESTING.md` |
| Modelos frente al precio | 1 492 mercados resueltos; ninguno supera al mercado: ver `docs/MODEL_VALIDATION.md` |
| `npm run check:sources` | 16 comprobaciones reales correctas |
| Yahoo con datos vivos | Comparación e importes en MXN correctos en el navegador; antes, varias llamadas recibieron 429 |

Al empezar, la suite Python no arrancaba; con las dependencias completas fallaban 183 pruebas.

## Errores pendientes

Ver `docs/KNOWN_ISSUES.md`.

## Bloqueos reales

- **T-20 PostgreSQL:** requiere que elijas proveedor y crees la cuenta.
- **T-37 Modo real del bot:** solo se puede comprobar con operaciones reales, que están prohibidas. No debe usarse.
- **T-30 Copiloto:** requiere una clave de OpenAI y aceptar su coste.

## Próxima tarea

Las tareas sin bloqueo están terminadas. Siguen T-20, T-30 y T-37, que dependen de ti.
