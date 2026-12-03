import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.planning import (
    BudgetCreate,
    BudgetResponse,
    BudgetUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import UserModel
from src.adapters.outbound.persistence.models.planning import BudgetModel
from src.adapters.outbound.persistence.models.transactions import CategoryModel

router = APIRouter(prefix="/budgets", tags=["Budgets"])


@router.get("", response_model=list[BudgetResponse])
def list_budgets(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    month_year: str | None = Query(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$"),
) -> list[BudgetModel]:
    stmt = select(BudgetModel).where(BudgetModel.user_id == current_user.id)
    if month_year:
        stmt = stmt.where(BudgetModel.month_year == month_year)
    return list(db.scalars(stmt.order_by(BudgetModel.month_year.desc())).all())


@router.post("", response_model=BudgetResponse, status_code=status.HTTP_201_CREATED)
def create_budget(
    payload: BudgetCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> BudgetModel:
    category = db.scalar(
        select(CategoryModel).where(
            CategoryModel.id == payload.category_id,
            or_(
                CategoryModel.user_id.is_(None),
                CategoryModel.user_id == current_user.id,
            ),
        )
    )
    if not category:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Categoría no encontrada"
        )

    budget = BudgetModel(
        user_id=current_user.id,
        category_id=payload.category_id,
        month_year=payload.month_year,
        limit_amount=payload.limit_amount,
    )
    db.add(budget)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe un presupuesto para esa categoría en ese mes",
        ) from exc

    db.refresh(budget)
    return budget


@router.patch("/{budget_id}", response_model=BudgetResponse)
def update_budget(
    budget_id: uuid.UUID,
    payload: BudgetUpdate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> BudgetModel:
    budget = db.scalar(
        select(BudgetModel).where(
            BudgetModel.id == budget_id, BudgetModel.user_id == current_user.id
        )
    )
    if not budget:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Presupuesto no encontrado"
        )

    budget.limit_amount = payload.limit_amount
    db.commit()
    db.refresh(budget)
    return budget


@router.delete("/{budget_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_budget(
    budget_id: uuid.UUID,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    budget = db.scalar(
        select(BudgetModel).where(
            BudgetModel.id == budget_id, BudgetModel.user_id == current_user.id
        )
    )
    if not budget:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Presupuesto no encontrado"
        )

    db.delete(budget)
    db.commit()