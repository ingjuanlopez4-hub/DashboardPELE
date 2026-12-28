# Backtesting

```bash
python scripts/history.py backfill --markets 50 --resolved 50   # precios pasados
python scripts/history.py record --markets 20 --interval 300    # libros, hasta interrumpirlo
python scripts/history.py status
python scripts/history.py backtest                              # solo datos reales
python scripts/entry_point.py whitepaper --top-n 50             # informe completo
```

Descargar de nuevo solo añade lo que falta.

El informe indica su composición: `historical`, `synthetic` o `mixed`. Solo el primero dice algo sobre mercados reales.

- Compra al ask y vende al bid guardados; si faltan, supone un tick peor que el medio y cuenta cuántas veces. En 435 libros reales el spread mediano fue de un tick, y dos ticks cubrían el 90 % de los mercados que cotizan en centavos.
- La tasa de comisión, 0,05, es un supuesto: no se guardan tarifas históricas.
- Sin descargar historial, el whitepaper usa precios sintéticos.
- Todos los mercados comparten un saldo y avanzan a la vez. Las órdenes del mismo instante se reparten el dinero libre en proporción, así que el orden de la lista no influye.
- Límites: 3 % por operación y 50 % invertido en total. Una posición abierta se valora a su coste, porque se cierra en el siguiente precio de su mercado.
- Lo comprado al último precio de un mercado resuelto se cobra a su pago final, sin comisión.
- El Sharpe y el p-valor usan un retorno por cada momento de cierre: las operaciones simultáneas no son observaciones independientes.
- No modela profundidad, latencia ni límites por evento o categoría.

## Sin información futura

- Cada punto de 30 min o 3 h es el primer precio de su intervalo: coincidió con los datos de un minuto en 561 de 561 casos.
- El pago final se guarda en `settlements`, nunca como precio.
- La señal solo recibe precios anteriores.
- Se incluyen mercados resueltos, pero elegidos por volumen total, que solo se conoce después. La muestra no es neutral.

## Resultado con datos reales (2026-12-28)

80 mercados (40 abiertos y 40 resueltos), 65 226 precios cada 3 h y parámetros por defecto.

**Cartera de 10 000 USD con costes supuestos:** −99,68 %. Empieza el 5 de enero de 2024 y se agota el 10 de abril, tras 770 operaciones en 6 mercados (1,4 % ganadoras). El capital compartido no fue el problema: nunca invirtió más del 15,05 % a la vez.

**Cada mercado por separado:**

| | Con costes supuestos | Sin costes |
|---|---|---|
| Retorno por operación, mediana de mercados | −15,83 % | +0,20 % |
| Mercados con pérdida | 75 de 79 | 22 de 79 |
| Mercados que pierden más del 90 % | 46 | 0 |

**La estrategia no es rentable.** La columna sin costes no se puede conseguir operando. Los cambios de precio tienden a deshacerse en el siguiente (61 de 71 mercados), lo que es compatible con el vaivén entre compra y venta y no con una ventaja. Acumulada en una cartera daría una ganancia ficticia, con compras de hasta 71 millones de contratos; por eso `--no-costs` no la muestra. No se han ajustado parámetros para mejorar el resultado.
