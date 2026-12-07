# Kairos

Aplicación de finanzas personales para registrar movimientos, organizar cuentas y tarjetas, planificar presupuestos y metas, y apoyarte en un asistente de IA para tomar mejores decisiones con tu dinero.

## ¿Por qué se llama Kairos?

Viene del griego Kairos (καιρός), que significa "el momento oportuno" o el instante preciso para tomar la decisión correcta.

## ¿Qué permite hacer?

- Ver un dashboard con gráficas de ingresos, gastos, presupuestos y metas.
- Gestionar bancos, cuentas y tarjetas, y registrar movimientos y transferencias.
- Importar estados de cuenta en PDF.
- Definir presupuestos por categoría y metas de ahorro.
- Consultar un asistente de IA (chat financiero, categorización y simulador de compras) con cuota diaria configurable por usuario.
- Usar la aplicación en modo claro u oscuro.

## Estructura del repositorio

| Carpeta | Contenido |
| --- | --- |
| [backend/](backend/README.md) | API REST (FastAPI + PostgreSQL) |
| [frontend/](frontend/README.md) | Aplicación web (Angular + Tailwind CSS) |
| [infra/](infra/README.md) | Infraestructura como código para Azure (Bicep) |
| [docs/](docs) | Producto (PRD, comandos) y arquitectura |
| `.github/workflows/` | CI y despliegue (ejecución manual) |

## Puesta en marcha rápida

1. Copia `.env.example` a `.env` y completa los valores.
2. Levanta la base de datos: `docker compose up -d`.
3. Aplica las migraciones y arranca la API: ver [backend](backend/README.md).
4. Arranca la web: ver [frontend](frontend/README.md).

## Documentación

- [Guía de comandos](docs/product/comandos_proyecto.md): Git, Docker, base de datos, despliegue y preguntas frecuentes.
- [PRD](docs/product/PRD.md)
- [Modelo de base de datos](docs/architecture/database-model.md)
- [Arquitectura del frontend](docs/architecture/frontend-architecture.md)
