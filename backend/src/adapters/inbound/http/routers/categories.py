import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy.orm import Session
from sqlalchemy import func, or_, select, update
from sqlalchemy.exc import IntegrityError

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.transactions import (
    CategoryCreate,
    CategoryResponse,
    CategoryUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import UserModel
from src.adapters.outbound.persistence.models.planning import BudgetModel
from src.adapters.outbound.persistence.models.transactions import (
    CategoryModel,
    TransactionModel,
)

router = APIRouter(prefix="/categories", tags=["Categories"])

def _assert_unique_category_name(
    db: Session,
    user_id: uuid.UUID,
    name: str,
    exclude_id: uuid.UUID | None = None,
) -> None:
    normalized = name.strip().lower()
    stmt = select(CategoryModel).where(
        func.lower(CategoryModel.name) == normalized,
        or_(CategoryModel.user_id.is_(None), CategoryModel.user_id == user_id),
    )
    if exclude_id:
        stmt = stmt.where(CategoryModel.id != exclude_id)

    if db.scalar(stmt):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe una categoría llamada '{name.strip()}'",
        )

@router.get("", response_model=list[CategoryResponse])
def list_categories(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> list[CategoryModel]:
    stmt = (
        select(CategoryModel)
        .where(
            or_(
                CategoryModel.user_id.is_(None),
                CategoryModel.user_id == current_user.id,
            )
        )
        .order_by(CategoryModel.name)
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=CategoryResponse, status_code=status.HTTP_201_CREATED)
def create_category(
    payload: CategoryCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> CategoryModel:
    clean_name = payload.name.strip()
    _assert_unique_category_name(db, current_user.id, clean_name)
    category = CategoryModel(
        user_id=current_user.id,
        parent_id=payload.parent_id,
        name=clean_name,
        icon=payload.icon.strip() if payload.icon else None,
    )
    db.add(category)
    db.commit()
    db.refresh(category)
    return category

@router.patch("/{category_id}", response_model=CategoryResponse)
def update_category(
    category_id: uuid.UUID,
    payload: CategoryUpdate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> CategoryModel:
    category = db.scalar(
        select(CategoryModel).where(
            CategoryModel.id == category_id,
            CategoryModel.user_id == current_user.id,
        )
    )
    if not category:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Categoría no encontrada o es global",
        )

    if payload.name is not None:
        _assert_unique_category_name(
            db, current_user.id, payload.name, exclude_id=category.id
        )
        category.name = payload.name.strip()
    if payload.icon is not None:
        category.icon = payload.icon.strip() or None

    db.commit()
    db.refresh(category)
    return category

@router.delete("/{category_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_category(
    category_id: uuid.UUID,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    replacement_category_id: uuid.UUID | None = Query(default=None),
) -> None:
    category = db.scalar(
        select(CategoryModel).where(
            CategoryModel.id == category_id,
            CategoryModel.user_id == current_user.id,
        )
    )
    if not category:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Categoría no encontrada o es global",
        )

    if replacement_category_id:
        if replacement_category_id == category_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="La categoría de reemplazo no puede ser la misma",
            )
        replacement = db.scalar(
            select(CategoryModel).where(
                CategoryModel.id == replacement_category_id,
                or_(
                    CategoryModel.user_id.is_(None),
                    CategoryModel.user_id == current_user.id,
                ),
            )
        )
        if not replacement:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Categoría de reemplazo no encontrada",
            )

        # 1. Reasignar movimientos
        db.execute(
            update(TransactionModel)
            .where(
                TransactionModel.user_id == current_user.id,
                TransactionModel.category_id == category_id,
            )
            .values(category_id=replacement_category_id)
        )

        # 2. Reasignar presupuestos (evitando choque por mes duplicado)
        old_budgets = list(
            db.scalars(
                select(BudgetModel).where(
                    BudgetModel.user_id == current_user.id,
                    BudgetModel.category_id == category_id,
                )
            ).all()
        )
        for b in old_budgets:
            conflict = db.scalar(
                select(BudgetModel).where(
                    BudgetModel.user_id == current_user.id,
                    BudgetModel.category_id == replacement_category_id,
                    BudgetModel.month_year == b.month_year,
                )
            )
            if conflict:
                db.delete(b)
            else:
                b.category_id = replacement_category_id
    else:
        # 1. Pasar movimientos a "Sin categoría"
        db.execute(
            update(TransactionModel)
            .where(
                TransactionModel.user_id == current_user.id,
                TransactionModel.category_id == category_id,
            )
            .values(category_id=None)
        )
        # 2. Eliminar presupuestos asociados a la categoría borrada
        old_budgets = list(
            db.scalars(
                select(BudgetModel).where(
                    BudgetModel.user_id == current_user.id,
                    BudgetModel.category_id == category_id,
                )
            ).all()
        )
        for b in old_budgets:
            db.delete(b)

    db.delete(category)
    db.commit()