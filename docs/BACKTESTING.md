# Backtesting

```bash
python scripts/entry_point.py whitepaper --top-n 50
```

El informe indica su composición: `historical`, `synthetic` o `mixed`. Solo el primero dice algo sobre mercados reales.

- Compra al ask y vende al bid guardados; si faltan, usa el medio y cuenta cuántas veces.
- La tasa de comisión, 0,05, es un supuesto: no se guardan tarifas históricas.
- La base suele estar vacía, y entonces todo es sintético.
- No modela profundidad, latencia ni capital compartido entre mercados.
