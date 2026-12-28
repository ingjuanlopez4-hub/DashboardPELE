# Auditoría técnica (2026-12-28)

Base: `1b570c0`. Estado: C = corregido y probado, A = abierto.

| ID | Prioridad | Hallazgo | Estado |
|---|---|---|---|
| A-01 | P0 | El retorno esperado restaba el spread, ya incluido en el ask | C |
| A-02 | P0 | Deriva `-σ²/2` en log-odds: sesgo sistemático hacia NO, en JS y Python | C |
| A-03 | P0 | Prueba de permutación invariante: barajar no cambia media ni desviación | C |
| A-04 | P0 | «Rendimientos» del análisis de robustez hechos con el signo de la orden, no con PnL | C |
| A-05 | P0 | Conclusiones fijas de significancia y viabilidad en el whitepaper | C |
| A-06 | P0 | Kelly con cuota 1:1 y probabilidad de NO sin invertir | C |
| A-07 | P0 | Backtest al precio medio, sin spread, con comisión que no existe | C |
| A-08 | P0 | Datos mixtos etiquetados como históricos; barridos mezclados con las operaciones | C |
| A-09 | P0 | Órdenes reales por defecto en dos puntos de entrada | C |
| A-10 | P1 | Suite Python irreproducible | C |
| A-11 | P1 | `eth-typing` sin fijar rompe instalaciones y Docker | C |
| A-12 | P1 | Los mercados v2 publican otro campo de resolución y pagos intermedios | C |
| A-13 | P1 | Gamma ya no envía `category`; se deducía por palabras clave | C |
| A-14 | P1 | Sin historial propio de precios ni libros (resuelto en T-21) | A |
| A-15 | P1 | Portafolio solo en el navegador, sin cuentas | A |
| A-16 | P1 | No existe ningún modelo de probabilidad validado | A |
| A-17 | P2 | Backtest por mercados en serie, no como cartera simultánea | A |
| A-18 | P2 | La volatilidad derivada del spread es arbitraria | A |
| A-19 | P2 | Dos proyectos de Vercel publican la misma rama | A |
