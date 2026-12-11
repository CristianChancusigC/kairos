import os

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import InterfaceError, OperationalError

from src.adapters.inbound.http.health_router import router as health_router
from src.adapters.inbound.http.routers.accounts import router as accounts_router
from src.adapters.inbound.http.routers.ai import router as ai_router
from src.adapters.inbound.http.routers.banks import router as banks_router
from src.adapters.inbound.http.routers.budgets import router as budgets_router
from src.adapters.inbound.http.routers.cards import router as cards_router
from src.adapters.inbound.http.routers.categories import router as categories_router
from src.adapters.inbound.http.routers.dashboard import router as dashboard_router
from src.adapters.inbound.http.routers.email_sync import router as email_sync_router
from src.adapters.inbound.http.routers.goals import router as goals_router
from src.adapters.inbound.http.routers.statements import router as statements_router
from src.adapters.inbound.http.routers.transactions import router as transactions_router
from src.adapters.inbound.http.routers.users import router as users_router
from src.config import settings

app = FastAPI(title=settings.app_name)

cors_origins = [
    origin.strip()
    for origin in os.getenv("CORS_ORIGINS", "http://localhost:4200").split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(OperationalError)
@app.exception_handler(InterfaceError)
async def database_unavailable_handler(
    _request: Request, _exc: Exception
) -> JSONResponse:
    return JSONResponse(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        content={
            "detail": (
                "La base de datos está iniciando o no está disponible temporalmente. "
                "Intenta de nuevo en unos segundos."
            )
        },
    )

app.include_router(health_router, prefix=settings.api_v1_prefix)
app.include_router(users_router, prefix=settings.api_v1_prefix)
app.include_router(banks_router, prefix=settings.api_v1_prefix)
app.include_router(accounts_router, prefix=settings.api_v1_prefix)
app.include_router(cards_router, prefix=settings.api_v1_prefix)
app.include_router(categories_router, prefix=settings.api_v1_prefix)
app.include_router(transactions_router, prefix=settings.api_v1_prefix)
app.include_router(statements_router, prefix=settings.api_v1_prefix)
app.include_router(budgets_router, prefix=settings.api_v1_prefix)
app.include_router(ai_router, prefix=settings.api_v1_prefix)
app.include_router(goals_router, prefix=settings.api_v1_prefix)
app.include_router(dashboard_router, prefix=settings.api_v1_prefix)
app.include_router(email_sync_router, prefix=settings.api_v1_prefix)