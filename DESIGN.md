---
name: PELE
description: Interfaz para decidir si una oportunidad merece capital, con datos legibles y su origen a la vista.
colors:
  paper: "#dceae6"
  paper-light: "#f7fbfa"
  ink: "#321844"
  carbon: "#74517f"
  signal: "#c94016"
  grid: "#a8c3bd"
  muted: "#485f5a"
  high: "#176a55"
  medium: "#8a5700"
  low: "#a83d2d"
typography:
  display: "Archivo Black, Arial Black, sans-serif"
  body: "Atkinson Hyperlegible, Arial, sans-serif"
  data: "Azeret Mono, Consolas, monospace"
---

# Sistema de diseño

La fuente de verdad son las variables de `:root` en `web/assets/styles.css`. Este documento explica cómo usarlas. `styles.css` contiene la base y el radar; `desk.css`, las tres pantallas.

## Color

| Variable | Uso |
|---|---|
| `ink` | Texto principal, cabecera y botones |
| `paper`, `paper-light` | Fondo general y paneles |
| `signal` | Foco visible y pestaña activa |
| `carbon`, `grid` | Bordes y divisores |
| `muted` | Notas, fechas y etiquetas |
| `high`, `low` | Ganancia y pérdida, siempre con signo |
| `medium` | Información incompleta |

El color nunca es la única señal: acompáñalo de texto o signo.

## Tipografía

- **Display:** titulares del radar y de sus herramientas. Nunca en párrafos ni cifras densas.
- **Body:** preguntas, explicaciones y tablas de las tres pantallas, con cifras tabulares.
- **Data:** etiquetas y metadatos cortos.

## Forma

- Esquinas rectas, bordes de un píxel y sin degradados. El círculo solo marca un estado o una posición.
- Controles de 44 px de alto como mínimo, salvo las acciones dentro de una fila.
- Foco: contorno de 3 px separado 4 px.

## Disposición

- Desde 320 px sin desplazamiento horizontal de la página.
- Hasta 1050 px los filtros pasan a dos columnas; hasta 900 px las pantallas quedan en una; hasta 720 px cada fila de tabla se convierte en una lista con etiquetas.
- Se respeta `prefers-reduced-motion`.

## Contenido

- Un dato ausente se muestra como «Sin dato», nunca como cero.
- Cada cifra externa indica su fuente y su hora.
- Carga, error y vacío tienen su propio mensaje, con el siguiente paso si existe.
