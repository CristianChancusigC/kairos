from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.outbound.ai.provider_adapter import get_ai_provider
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import UserModel
from src.adapters.outbound.persistence.models.transactions import (
    CategoryModel,
    TransactionModel,
)
from src.ports.ai_provider import AIProviderPort

router = APIRouter(prefix="/ai", tags=["AI"])


class AutoCategorizeResponse(BaseModel):
    processed: int
    categorized: int
    uncategorized: int


@router.post("/categorize", response_model=AutoCategorizeResponse)
def auto_categorize_transactions(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
    limit: int = 50,
) -> AutoCategorizeResponse:
    categories = list(
        db.scalars(
            select(CategoryModel).where(
                or_(
                    CategoryModel.user_id.is_(None),
                    CategoryModel.user_id == current_user.id,
                )
            )
        ).all()
    )
    if not categories:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Crea al menos una categoría antes de ejecutar la clasificación automática",
        )

    pending_txs = list(
        db.scalars(
            select(TransactionModel)
            .where(
                TransactionModel.user_id == current_user.id,
                TransactionModel.category_id.is_(None),
            )
            .limit(limit)
        ).all()
    )
    if not pending_txs:
        return AutoCategorizeResponse(processed=0, categorized=0, uncategorized=0)

    cat_by_name = {c.name: c.id for c in categories}
    batch_input = [{"id": str(tx.id), "description": tx.description} for tx in pending_txs]

    assignments = ai_provider.categorize_batch(
        transactions=batch_input,
        categories=list(cat_by_name.keys()),
    )

    categorized = 0
    for tx in pending_txs:
        assigned_name = assignments.get(str(tx.id))
        if assigned_name and assigned_name in cat_by_name:
            tx.category_id = cat_by_name[assigned_name]
            categorized += 1

    db.commit()
    return AutoCategorizeResponse(
        processed=len(pending_txs),
        categorized=categorized,
        uncategorized=len(pending_txs) - categorized,
    )