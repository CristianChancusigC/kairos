import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.transactions import (
    CategoryCreate,
    CategoryResponse,
    CategoryUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import UserModel
from src.adapters.outbound.persistence.models.transactions import CategoryModel

router = APIRouter(prefix="/categories", tags=["Categories"])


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
    category = CategoryModel(
        user_id=current_user.id,
        parent_id=payload.parent_id,
        name=payload.name.strip(),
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

    db.delete(category)
    db.commit()