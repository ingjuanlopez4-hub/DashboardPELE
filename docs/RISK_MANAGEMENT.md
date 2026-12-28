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

Una orden límite pendiente reserva su capital, que ya cuenta en los límites de exposición. No se ejecuta mientras la caída o las pérdidas seguidas bloqueen las compras.

La caída se mide desde el capital inicial o el máximo posterior e incluye la valoración del momento. Las pérdidas consecutivas se cuentan por posición, no por venta. Si todo se vendió con un bloqueo activo, solo se levanta reiniciando el portafolio.

## Liquidez ya tomada

El libro real sigue mostrando las órdenes que tu simulación ya ejecutó. PELE las descuenta por contrato y precio hasta que ese nivel desaparece del libro. Es conservador: si otras órdenes ocupan el mismo precio antes de la siguiente lectura, tarda en verlas.

## Posiciones que se mueven juntas

Portafolio correlaciona los cambios cada 6 h del último mes entre posiciones de eventos distintos, con 60 cambios comunes como mínimo. Si todo el intervalo del 95 % supera 0,3, las trata como una sola apuesta y avisa si juntas pasan del 10 %. No bloquea.

Una correlación baja no prueba independencia: el 2026-12-28, «Rubio gana la nominación» y «Rubio gana la presidencia» daban 0,24 aunque lo segundo casi exige lo primero.

Los límites del bot son otros: `src/config/live_settings.py`. En simulación calcula el tamaño sobre `PAPER_BALANCE_USDC` (10 000 por defecto) y no lee ninguna billetera.
