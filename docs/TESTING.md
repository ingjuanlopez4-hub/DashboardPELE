# Pruebas

| Comando | Cubre |
|---|---|
| `npm run test:web` | Cálculos, decisiones, portafolio, clientes |
| `npm run test:e2e` | Flujo completo en cuatro pantallas, fallos de la fuente, política de seguridad |
| `npm run check:sources` | Datos reales: Gamma, CLOB, Data API y Yahoo |
| `python -m pytest tests -q` | Bot, backtest y estadística |

`PELE_SHOTS=carpeta npm run test:e2e` guarda capturas. CI ejecuta todo en cada push.

Las fuentes externas se sustituyen por respuestas sintéticas. `npm run check:sources` compara las respuestas reales con lo que PELE supone. GitHub la ejecuta cada lunes desde que esté en `main`. `SIN COMPROBAR` no significa que la fuente esté bien.
