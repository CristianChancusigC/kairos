from datetime import date

from fastapi import HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.outbound.persistence.models import AIUsageModel
from src.config import settings


def consume_ai_quota(db: Session, user_id: str) -> dict:
    """Valida y descuenta 1 petición diaria. Si el límite está apagado, deja pasar."""
    if not settings.ai_rate_limit_enabled:
        return {"enabled": False, "limit": None, "remaining": None}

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

    if usage.request_count >= settings.ai_daily_limit:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"Alcanzaste tu límite diario de {settings.ai_daily_limit} consultas de IA. Intenta nuevamente mañana.",
        )

    usage.request_count += 1
    db.commit()

    return {
        "enabled": True,
        "limit": settings.ai_daily_limit,
        "remaining": settings.ai_daily_limit - usage.request_count,
    }