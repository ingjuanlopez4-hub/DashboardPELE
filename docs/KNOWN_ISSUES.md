# Problemas conocidos

- Yahoo limita las peticiones (429), sobre todo desde servidores compartidos. La app lo avisa y mantiene USD.
- El portafolio vive en un solo navegador: borrar sus datos lo elimina. Usa «Copia de seguridad».
- En mercados que no son Sí/No, el centro muestra la probabilidad del primer resultado.
- Una resolución en disputa no se señala; el mercado sigue pendiente.
- Las tarjetas del centro usan cuatro puntos de Gamma. El historial completo está en el Analizador.
- Polymarket no publica libros pasados. Solo existen desde que se ejecuta `history.py record`, que necesita un equipo encendido.
- La serie de 3 h se publica con horas de retraso.
- `entry_point.py whitepaper` recorre los mercados con un solo saldo: si el primero lo agota, los demás no se evalúan (T-22). `history.py backtest` los evalúa por separado.
- La estrategia del whitepaper pierde con precios reales; ver `BACKTESTING.md`.
- Kelly usa la probabilidad de que el precio suba como si fuera la de cobrar el contrato, y sobredimensiona los contratos baratos.
- No hay noticias ni eventos programados.
- La volatilidad del bot mezcla historial con una conversión arbitraria del spread.
- Pytest muestra a veces «Event loop is closed» en un hilo de `aiosqlite`. No hace fallar pruebas y no se ha localizado la causa.
