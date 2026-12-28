# Despliegue

Los detalles de la web están en [`WEB_DEPLOYMENT.md`](../WEB_DEPLOYMENT.md).

- `main` se publica solo en producción, en `dashboard-pele` y `dashboard-pele-2zpb`.
- Las demás ramas generan vistas previas.
- La web no necesita secretos.
- El bot usa el `Dockerfile`, con `DRY_RUN=true` y `--dry-run`, que siempre prevalece.
