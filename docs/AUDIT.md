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
| A-14 | P1 | Sin historial propio de precios ni libros (resuelto en T-21) | C |
| A-15 | P1 | Portafolio solo en el navegador, sin cuentas | A |
| A-16 | P1 | No existe ningún modelo de probabilidad validado | A |
| A-17 | P2 | Backtest por mercados en serie, no como cartera simultánea | C |
| A-18 | P2 | La volatilidad derivada del spread es arbitraria | C |
| A-19 | P2 | Tres proyectos de Vercel publican la misma rama; se conserva `dashboard-pele` y falta borrar los otros dos | A |

## Segunda revisión: el bot (2026-12-28)

| ID | Prioridad | Hallazgo | Estado |
|---|---|---|---|
| A-20 | P0 | La ventaja se medía contra 0,5 y sin signo: nunca apostaba en contra | C |
| A-21 | P0 | Las fuentes sin opinión arrastraban la probabilidad hacia 0,5 | C |
| A-22 | P0 | `BUY_NO` compraba el mismo contrato al precio del Sí | C |
| A-23 | P0 | FinBERT analizaba titulares inventados | C |
| A-24 | P0 | Un libro sin eventos votaba a la baja con confianza máxima, y el ruido de Monte Carlo también votaba | C |
| A-25 | P0 | Kelly del backtest usaba la probabilidad de que el precio subiera | C |
| A-26 | P0 | La fracción del saldo se enviaba como número de contratos | C |
| A-27 | P0 | La orden maker cambiaba el precio límite: vender 100 contratos pedía 0,5 USDC en total | C |
| A-28 | P1 | Comisión con exponente 2; los 100 mercados más activos publican 1 | C |
| A-29 | P1 | Kelly y ventaja del bot usaban el punto medio, sin spread ni comisión | C |
| A-30 | P1 | En modo real, cada compra cuenta como pérdida diaria | A |
| A-31 | P1 | En modo real, stop-loss y take-profit no reciben precios | A |

## Tercera revisión: el portafolio simulado (2026-12-28)

| ID | Prioridad | Hallazgo | Estado |
|---|---|---|---|
| A-32 | P0 | Tras 2 000 valoraciones se borraba el máximo: una caída del 20 % medía 0 % y se levantaba el bloqueo | C |
| A-33 | P0 | Se podía vender una y otra vez a las mismas 10 órdenes: el patrimonio subía de 954,90 a 999 sin cambiar el precio | C |
| A-34 | P0 | Una orden límite se ejecutaba contra un libro guardado horas antes si el nuevo no respondía | C |
| A-35 | P0 | Las órdenes límite se ejecutaban antes de medir la caída de ese momento | C |
| A-36 | P1 | La orden mínima son 5 contratos, no 5 USDC: se rechazaban compras válidas | C |
| A-37 | P1 | Un reloj atrasado hacía pasar por reciente cualquier libro | C |
| A-38 | P1 | «Tu error es menor que el del mercado» no comprobaba si era azar | C |
| A-39 | P1 | Vender una posición en cinco partes contaba como cinco pérdidas y bloqueaba las compras | C |
| A-40 | P1 | La salida de una orden límite se calculaba con compras por encima de su precio | C |
| A-41 | P2 | Un activo sin moneda publicada se mostraba en dólares | C |
| A-43 | P1 | El bot sumaba cada compra a la exposición de todos los mercados, y algunas órdenes fallidas seguían contando | C |
| A-42 | P2 | El motivo de una venta rechazada desaparecía al instante | C |
| A-44 | P1 | Diez pruebas dejaban bases de datos abiertas y a veces la suite no terminaba, también en CI | C |
