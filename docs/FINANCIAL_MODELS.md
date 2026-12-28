# Modelos financieros

## Contrato binario

- Compra: se recorren los asks hasta agotar el capital. Venta: los bids.
- Comisión: `contratos × tasa × (p(1−p))^exponente`, solo para quien toma liquidez.
- `coste = importe + comisión`; `VE = p × contratos − coste`; `equilibrio = coste / contratos`.
- El spread no se resta: ya está en el ask.

La fórmula, la tasa por mercado y el cobro en USDC se contrastaron con la [documentación oficial](https://docs.polymarket.com/trading/fees) el 2026-12-28. Polymarket redondea a 5 decimales; PELE redondea en contra del usuario a 6, con diferencia menor de 0,00001 USDC por nivel.

Se opera con enteros de una millonésima, no con coma flotante.

El bot y el backtest suponen una tasa de 0,05 y exponente 1. Es la tasa más alta de los 100 mercados más activos el 2026-12-28; el bot no lee la de cada mercado.

## Kelly

`f = (p − c) / (1 − c)`, con `p` = probabilidad de que el contrato pague y `c` = ask más comisión. Se aplica una fracción y un tope. Apostar en contra es comprar el contrato contrario a `1 − bid`.

## Monte Carlo en log-odds

`dx = σ²(p − ½)dt + σdW` mantiene la media en el precio actual. Mide incertidumbre; no predice el resultado.

## Activos de Yahoo

Movimiento browniano geométrico calibrado con un año de cierres. Las sesiones por año se miden en la serie y el horizonte son días naturales. Extrapola la tendencia pasada, que es muy ruidosa, y no incluye dividendos.

## Comparación de activos

- Cada cierre se asigna a su fecha en la bolsa de origen. La sesión de hoy se descarta porque puede seguir abierta.
- Solo se usan fechas con precio, y tipo de cambio, para todos. Mínimo 31.
- `valor = precio / tipo de su moneda por USD × tipo de la moneda común por USD`, con el tipo de cada día. Sin tipo de cambio no se compara.
- Correlación de Pearson de los cambios logarítmicos entre fechas comunes, con intervalo de Fisher del 95 %.
- Usa el cierre ajustado por dividendos cuando Yahoo lo publica; si no, lo avisa.
