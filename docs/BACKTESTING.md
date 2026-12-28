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
- No modela profundidad, latencia ni capital compartido entre mercados.

## Sin información futura

- Cada punto de 30 min o 3 h es el primer precio de su intervalo: coincidió con los datos de un minuto en 561 de 561 casos.
- El pago final se guarda en `settlements`, nunca como precio.
- La señal solo recibe precios anteriores.
- Se incluyen mercados resueltos, pero elegidos por volumen total, que solo se conoce después. La muestra no es neutral.

## Resultado con datos reales (2026-12-28)

80 mercados (40 abiertos y 40 resueltos), 65 226 precios cada 3 h, parámetros por defecto, 10 000 USD por mercado:

| | Con costes supuestos | Sin costes |
|---|---|---|
| Operaciones | 39 860 | 49 777 |
| Retorno por operación, mediana de mercados | −15,69 % | +0,32 % |
| Mercados con pérdida | 74 de 78 | 19 de 79 |
| Mercados que pierden más del 90 % | 46 | 0 |

**La estrategia no es rentable.** La columna sin costes no se puede conseguir operando, y parte de esa ventaja puede ser ruido del último precio entre compra y venta. No se han ajustado parámetros para mejorar el resultado.
