# Gestión de riesgo

Valores experimentales para simulación. No están validados.

| Límite | Valor |
|---|---|
| Capital por operación | 3 % |
| Mismo evento | 10 % |
| Categoría | 25 % |
| Exposición total | 50 % |
| Caída desde el máximo | 15 % |
| Pérdidas consecutivas | 5 |
| Spread / deslizamiento | 5 pp / 3 pp |
| Pérdida al vender de inmediato | 15 % |

Una orden límite pendiente reserva su capital, pero no vuelve a comprobar los límites al ejecutarse.

Los límites del bot son otros: `src/config/live_settings.py`. En simulación calcula el tamaño sobre `PAPER_BALANCE_USDC` (10 000 por defecto) y no lee ninguna billetera.
