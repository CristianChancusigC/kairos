# Kairos — Frontend

Aplicación web de Kairos construida con Angular 21 (Signals, componentes standalone) y Tailwind CSS. Las gráficas usan Chart.js y el inicio de sesión MSAL con Microsoft Entra External ID.

## Estructura

```
src/app/
├── core/        # servicios HTTP, modelos, autenticación, estado, utilidades, parser de PDF
├── layout/      # shell: menú lateral, cabecera y configuración (tema y cerrar sesión)
├── features/    # vistas: dashboard, cuentas, movimientos, presupuestos, metas, importar PDF, asistente IA, login
└── shared/      # componentes reutilizables: tabla con selección y filtros, modal, gráficas, iconos, stat-card
```

El sistema de diseño usa variables CSS para el tema claro/oscuro; las gráficas leen esos mismos colores y se actualizan al cambiar de tema.

## Requisitos

- Node.js y npm (`npm@10.9`)
- Backend corriendo en local (ver [backend](../backend/README.md)) o apuntando a uno desplegado

## Comandos

Desde `frontend/`:

| Comando | Qué hace |
| --- | --- |
| `npm install` | Instala dependencias |
| `npm run start` | Servidor de desarrollo en `http://localhost:4200` |
| `npm run build` | Compila para producción en `dist/kairos-web` |
| `ng test` | Pruebas unitarias (Vitest) |

## Configuración

La URL de la API y los datos de Entra viven en `src/environments/` (`environment.ts` y `environment.prod.ts`). La configuración de rutas de Azure Static Web Apps está en `public/staticwebapp.config.json`.

## Despliegue

Se publica en Azure Static Web Apps; los pasos están en la [guía de comandos](../docs/product/comandos_proyecto.md).
