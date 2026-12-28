# Arquitectura

```
Navegador (web/) ── /api/markets, /api/book, /api/history ──> Gamma, CLOB y Data API de Polymarket
       │         └─ /api/projection, /api/compare ──────────> Yahoo Finance
       └─ localStorage: portafolio y vigilancia

Bot Python (src/, ejecucion.py) ──> SQLite; proceso aparte, simulado por defecto
```

- El navegador calcula costes, decisiones y contabilidad con módulos puros que Node también prueba.
- Las funciones de Vercel son proxies sin estado ni secretos.
- El bot no comparte código ni datos con la web.

El servidor local aplica las cabeceras de `vercel.json`, así que las pruebas detectan lo que la política de seguridad bloquea.
