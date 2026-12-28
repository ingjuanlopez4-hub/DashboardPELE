# Backtesting

```bash
python scripts/history.py backfill --markets 50 --resolved 50   # precios pasados
python scripts/history.py record --markets 20 --interval 300    # libros, hasta interrumpirlo
python scripts/history.py status
python scripts/history.py backtest                              # solo datos reales
python scripts/history.py evaluate                              # modelos frente al precio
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

## Señal y tamaño

Cada componente da su probabilidad de que el contrato pague. El que no tiene opinión toma el precio del mercado. La ventaja es la media ponderada menos el precio, y Kelly usa esa misma probabilidad con el coste completo.

- El libro mueve la probabilidad hasta 15 puntos; es un supuesto.
- La reversión cree en el primer precio conocido; es una hipótesis que `evaluate` no respalda.

## Sin información futura

- Cada punto de 30 min o 3 h es el primer precio de su intervalo: coincidió con los datos de un minuto en 561 de 561 casos.
- El pago final se guarda en `settlements`, nunca como precio.
- La señal solo recibe precios anteriores.
- Se incluyen mercados resueltos, pero elegidos por volumen total, que solo se conoce después. La muestra no es neutral.

## Resultado con datos reales (2026-12-28)

80 mercados (40 abiertos y 40 resueltos), 59 375 precios cada 3 h y parámetros por defecto. «Antes» es el cálculo de Kelly erróneo, repetido sobre los mismos datos.

| | Antes | Ahora |
|---|---|---|
| Cartera de 10 000 USD con costes supuestos | −99,68 % | −99,67 % |
| Operaciones y mercados | 770 en 6 | 1 056 en 4 |
| Operaciones ganadoras | 1,4 % | 3,4 % |
| Retorno por operación con costes, mediana de mercados | −15,56 % | −12,38 % |
| Retorno por operación sin costes, mediana de mercados | +0,21 % | +0,19 % |
| Mercados con pérdida, con costes | 75 de 79 | 49 de 56 |

**La estrategia no es rentable, y el error de Kelly no era la causa.** Compra y vende en cada paso de 3 h, así que paga comisión y spread en cada uno. El resultado sin costes no se puede conseguir operando; por eso `--no-costs` no muestra la cartera. No se han ajustado parámetros para mejorar el resultado.
