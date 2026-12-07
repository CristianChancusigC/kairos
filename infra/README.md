# Kairos — Infraestructura

Definición de la infraestructura en Azure con Bicep, en [azure/main.bicep](azure/main.bicep).

## Recursos

| Recurso | Uso |
| --- | --- |
| Log Analytics + Application Insights | Logs y monitoreo |
| Azure Container Registry | Imágenes Docker del backend |
| Key Vault | Secretos (por ejemplo, la URL de la base de datos) |
| Container Apps (entorno + app) | Ejecuta el backend |
| Static Web Apps | Hospeda el frontend |

Parámetros principales: `appName` (por defecto `kairos`), `env` (por defecto `dev`) y `location` (la del grupo de recursos). Los nombres resultantes siguen el patrón `rg-kairos-dev`, `ca-kairos-dev-backend` y `swa-kairos-dev-frontend`.

## Despliegue

Con la CLI de Azure, sobre el grupo de recursos existente:

```powershell
az deployment group create -g rg-kairos-dev -n main --template-file infra/azure/main.bicep
```

Las salidas del despliegue (`acrName`, `acrLoginServer`, `frontendUrl`) se usan después para publicar el backend y el frontend. Ver la [guía de comandos](../docs/product/comandos_proyecto.md).

También existe un workflow manual en `.github/workflows/deploy.yml`.
