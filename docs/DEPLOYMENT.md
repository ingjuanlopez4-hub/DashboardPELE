# Despliegue

Los detalles de la web están en [`WEB_DEPLOYMENT.md`](../WEB_DEPLOYMENT.md).

- `main` se publica solo en producción. La web oficial es `dashboard-pele.vercel.app`.
- Los proyectos `dashboard-pele-6aec` y `dashboard-pele-2zpb` están duplicados y se van a retirar. Mientras existan, Vercel también publica `main` en ellos. El portafolio se guarda por dirección: antes de borrar uno, descarga su «Copia de seguridad» e impórtala en `dashboard-pele` si lo usaste.
- Las demás ramas generan vistas previas.
- La web no necesita secretos.
- El bot usa el `Dockerfile`, con `DRY_RUN=true` y `--dry-run`, que siempre prevalece.
