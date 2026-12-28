# Modelos financieros

## Contrato binario

- Compra: se recorren los asks hasta agotar el capital. Venta: los bids.
- Comisión: `contratos × tasa × (p(1−p))^exponente`, solo para quien toma liquidez.
- `coste = importe + comisión`; `VE = p × contratos − coste`; `equilibrio = coste / contratos`.
- El spread no se resta: ya está en el ask.

La fórmula, la tasa por mercado y el cobro en USDC se contrastaron con la [documentación oficial](https://docs.polymarket.com/trading/fees) el 2026-12-28. Polymarket redondea a 5 decimales; PELE redondea en contra del usuario a 6, con diferencia menor de 0,00001 USDC por nivel.

Se opera con enteros de una millonésima, no con coma flotante.

## Monte Carlo en log-odds

`dx = σ²(p − ½)dt + σdW` mantiene la media en el precio actual. Mide incertidumbre; no predice el resultado.

## Activos de Yahoo

Movimiento browniano geométrico calibrado con un año de cierres. Las sesiones por año se miden en la serie y el horizonte son días naturales. Extrapola la tendencia pasada, que es muy ruidosa, y no incluye dividendos.
