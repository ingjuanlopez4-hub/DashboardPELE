# Problemas conocidos

- Yahoo limita las peticiones (429), sobre todo desde servidores compartidos. La app lo avisa y mantiene USD.
- El portafolio vive en un solo navegador: borrar sus datos lo elimina. Usa «Copia de seguridad» e «Importar una copia de seguridad». Importar reemplaza; no junta dos portafolios.
- En mercados que no son Sí/No, el centro muestra la probabilidad del primer resultado.
- Una resolución en disputa no se señala; el mercado sigue pendiente.
- Las tarjetas del centro usan cuatro puntos de Gamma. El historial completo está en el Analizador.
- Polymarket no publica libros pasados. Solo existen desde que se ejecuta `history.py record`, que necesita un equipo encendido.
- La serie de 3 h se publica con horas de retraso.
- La estrategia del whitepaper agota la cartera con precios reales; ver `BACKTESTING.md`.
- No hay noticias ni eventos programados. Sin ellas ni señal externa conectada, el bot no genera operaciones.
- La volatilidad del bot supone precios cada hora, aunque lleguen a otro ritmo. Solo afecta a la dispersión informativa de Monte Carlo.
- El detector de «wick» solo ve niveles con tamaño cero, que el libro en vivo elimina: en la práctica no detecta nada.
- La señal externa no distingue qué contrato sube con el activo. Hay que resolverlo antes de conectarla.
- El bot simulado da por ejecutada toda orden límite y no lleva una cuenta: su saldo es fijo (`PAPER_BALANCE_USDC`).
- Modo real, no apto para usarse: cada compra cuenta como pérdida diaria, y stop-loss y take-profit no reciben precios.
- Pytest muestra a veces «Event loop is closed» en un hilo de `aiosqlite`. No hace fallar pruebas y no se ha localizado la causa.
