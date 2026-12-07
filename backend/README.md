# Kairos — Backend

API REST de Kairos construida con FastAPI, SQLAlchemy y PostgreSQL. Autenticación con Microsoft Entra External ID.

## Estructura

Sigue una arquitectura por capas (puertos y adaptadores):

```
src/
├── adapters/
│   ├── inbound/http/     # routers, schemas (Pydantic) y autenticación
│   └── outbound/         # persistencia (modelos SQLAlchemy) y proveedores de IA
├── application/          # casos de uso
├── domain/               # reglas y enums del dominio
├── ports/                # contratos (p. ej. proveedor de IA)
├── config.py             # configuración desde variables de entorno
└── main.py               # app FastAPI
alembic/                  # migraciones de base de datos
```

Routers: usuarios, bancos, cuentas, tarjetas, categorías, movimientos, estados de cuenta, presupuestos, metas, dashboard e IA.

## Requisitos

- Python 3.12 o superior
- PostgreSQL (se levanta con `docker compose up -d` desde la raíz)

## Configuración

Las variables se leen del `.env` de la raíz (plantilla en `.env.example`): conexión a la base (`DATABASE_URL`), datos de Entra, proveedor de IA (`AI_PROVIDER`: `foundry`, `ollama` o `mock`) y sus límites (`AI_DAILY_LIMIT`, `AI_CHAT_MAX_CHARS`, `AI_MAX_OUTPUT_TOKENS`).

## Ejecutar en local

Desde `backend/`:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
alembic upgrade head
uvicorn src.main:app --reload --port 8000
```

Documentación interactiva: `http://localhost:8000/docs`.

## Cuota de IA

Cada usuario consume una cuota diaria (`AI_DAILY_LIMIT`). La columna `users.ai_unlimited` marca a quienes no tienen límite; se cambia directamente en la base de datos (ver la [guía de comandos](../docs/product/comandos_proyecto.md)).

## Calidad de código

```powershell
ruff check src       # lint
ruff check src --fix # corrige lo seguro (incluye ordenar imports)
ruff format src      # formato
```

## Migraciones

Tras modificar un modelo, genera y aplica la migración:

```powershell
alembic revision --autogenerate -m "descripcion"
alembic upgrade head
```

## Docker

```powershell
docker build -t kairos-backend:local .
```

El despliegue a Azure está descrito en la [guía de comandos](../docs/product/comandos_proyecto.md).
