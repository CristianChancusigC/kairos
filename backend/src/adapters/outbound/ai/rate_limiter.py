from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.outbound.persistence.models import AIUsageModel
from src.config import settings


def get_ai_quota_status(db: Session, user_id: str, unlimited: bool = False) -> dict:
    """Consulta la cuota del día sin descontar."""
    if unlimited:
        return {"unlimited": True, "limit": None, "remaining": None}
    used = db.execute(
        select(AIUsageModel.request_count).where(
            AIUsageModel.user_id == user_id,
            AIUsageModel.usage_date == date.today(),
        )
    ).scalar_one_or_none()
    limit = settings.ai_daily_limit
    return {"unlimited": False, "limit": limit, "remaining": max(limit - (used or 0), 0)}


def consume_ai_quota(db: Session, user_id: str, unlimited: bool = False) -> dict:
    """Valida y descuenta 1 petición diaria.

    Si el usuario es ilimitado (`users.ai_unlimited`), no se bloquea pero se registra el uso.
    """
    today = date.today()
    stmt = select(AIUsageModel).where(
        AIUsageModel.user_id == user_id,
        AIUsageModel.usage_date == today,
    )
    usage = db.execute(stmt).scalar_one_or_none()

    if usage is None:
        usage = AIUsageModel(user_id=user_id, usage_date=today, request_count=0, tokens_used=0)
        db.add(usage)
        db.flush()

    if unlimited:
        usage.request_count += 1
        db.commit()
        return {"enabled": True, "unlimited": True, "limit": None, "remaining": None}

    if usage.request_count >= settings.ai_daily_limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Alcanzaste tu límite diario de {settings.ai_daily_limit} consultas de IA. Intenta nuevamente mañana.",
        )

    usage.request_count += 1
    db.commit()

    return {
        "enabled": True,
        "unlimited": False,
        "limit": settings.ai_daily_limit,
        "remaining": settings.ai_daily_limit - usage.request_count,
    }