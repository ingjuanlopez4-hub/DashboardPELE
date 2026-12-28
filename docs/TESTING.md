# Pruebas

| Comando | Cubre |
|---|---|
| `npm run test:web` | Cálculos, decisiones, portafolio, clientes |
| `npm run test:e2e` | Flujo completo en cuatro pantallas, fallos de la fuente, política de seguridad |
| `python -m pytest tests -q` | Bot, backtest y estadística |

`PELE_SHOTS=carpeta npm run test:e2e` guarda capturas. CI ejecuta todo en cada push.

Las fuentes externas se sustituyen por respuestas sintéticas. La comprobación con datos reales es manual y su última fecha está en `PROGRESS.md`.
