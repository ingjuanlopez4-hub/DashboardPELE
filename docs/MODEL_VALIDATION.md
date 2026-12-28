# Validación de modelos

**Hoy no hay ningún modelo con ventaja demostrada sobre el precio del mercado.**

## Modelos simples frente al mercado (2026-12-28)

`python scripts/history.py evaluate`, con 1 492 mercados resueltos. Brier: cuanto más bajo, mejor.

| Modelo | 1 día | 7 días | 30 días |
|---|---|---|---|
| Precio del mercado | 0,1647 | 0,1408 | 0,1130 |
| Frecuencia pasada de aciertos | 0,2209 | 0,1843 | 0,1766 |
| Media de la última semana | 0,1647 | 0,1424 | 0,1170 |
| Reversión al primer precio | 0,1636 | 0,1396 | 0,1177 |
| Precio recalibrado | 0,1633 | 0,1376 | 0,1142 |
| Mercados evaluados | 1 127 | 847 | 729 |

La mejor diferencia, la del precio recalibrado a 7 días, tiene un p-valor ajustado de 0,35: es compatible con el azar.

- Cada mercado aporta un pronóstico por edad, contada desde su primer precio. Contar hacia atrás desde la resolución usaría una fecha que nadie conocía.
- Los modelos aprenden solo de mercados ya liquidados en ese momento, con un mínimo de 100.
- El bootstrap remuestrea días de resolución completos y exige 30. El p-valor se corrige por las 12 combinaciones de modelo y edad.
- La muestra se elige por volumen total, que solo se conoce después. Los mercados con sorpresas atraen volumen, así que la calibración medida no es la de todo Polymarket.

## Champion y Challenger

El precio del mercado es el modelo de referencia. `history.py champion MODELO` solo lo sustituye si la última evaluación muestra una mejora significativa en alguna edad y ningún empeoramiento significativo. `--rollback` vuelve al anterior. Las evaluaciones y los cambios se guardan y no se editan.

Hoy ningún modelo cumple. PELE no usa este registro para operar: con el mercado como referencia no hay probabilidad propia que mostrar.

## Backtests y estimaciones

- Prueba: bootstrap circular por bloques, con la serie centrada para imponer media no positiva. Mínimo 30 resultados.
- Varias configuraciones: corrección de Bonferroni con el número de combinaciones probadas.
- Fuera de muestra: corte cronológico con parámetros fijos, solo con precios observados.
- Sharpe por operación, sin anualizar. Los diarios cuentan los días sin operaciones.
- Tus estimaciones: Brier, log loss y sesgo frente al mercado, desde 30 mercados resueltos.
