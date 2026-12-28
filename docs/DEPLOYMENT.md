# Despliegue

Los detalles de la web están en [`WEB_DEPLOYMENT.md`](../WEB_DEPLOYMENT.md).

- `main` se publica solo en producción. El 2026-12-28 `dashboard-pele-6aec.vercel.app` servía la versión actual y `dashboard-pele.vercel.app` una anterior, sin portafolio ni analizador.
- Las demás ramas generan vistas previas.
- La web no necesita secretos.
- El bot usa el `Dockerfile`, con `DRY_RUN=true` y `--dry-run`, que siempre prevalece.
