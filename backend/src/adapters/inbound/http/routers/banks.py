import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.financial_entities import (
    BankCreate,
    BankResponse,
    BankUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import BankModel, UserModel

router = APIRouter(prefix="/banks", tags=["Banks"])


def _assert_unique_bank_name(
    db: Session,
    user_id: uuid.UUID,
    name: str,
    exclude_id: uuid.UUID | None = None,
) -> None:
    stmt = select(BankModel).where(
        BankModel.user_id == user_id,
        func.lower(BankModel.name) == name.strip().lower(),
    )
    if exclude_id:
        stmt = stmt.where(BankModel.id != exclude_id)

    if db.scalar(stmt.limit(1)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=f"Ya existe un banco llamado '{name.strip()}'",
        )


@router.get("", response_model=list[BankResponse])
def list_banks(
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[BankModel]:
    stmt = (
        select(BankModel)
        .where(BankModel.user_id == current_user.id)
        .order_by(BankModel.name)
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=BankResponse, status_code=status.HTTP_201_CREATED)
def create_bank(
    payload: BankCreate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BankModel:
    _assert_unique_bank_name(db, current_user.id, payload.name)
    bank = BankModel(
        user_id=current_user.id,
        name=payload.name.strip(),
        country_code=payload.country_code.upper(),
    )
    db.add(bank)
    db.commit()
    db.refresh(bank)
    return bank


@router.patch("/{bank_id}", response_model=BankResponse)
def update_bank(
    bank_id: uuid.UUID,
    payload: BankUpdate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> BankModel:
    bank = db.scalar(
        select(BankModel).where(
            BankModel.id == bank_id, BankModel.user_id == current_user.id
        )
    )
    if not bank:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Banco no encontrado"
        )

    if payload.name is not None:
        _assert_unique_bank_name(db, current_user.id, payload.name, exclude_id=bank.id)
        bank.name = payload.name.strip()
    if payload.country_code is not None:
        bank.country_code = payload.country_code.upper()

    db.commit()
    db.refresh(bank)
    return bank


@router.delete("/{bank_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_bank(
    bank_id: uuid.UUID,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    bank = db.scalar(
        select(BankModel).where(
            BankModel.id == bank_id, BankModel.user_id == current_user.id
        )
    )
    if not bank:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Banco no encontrado"
        )

    try:
        db.delete(bank)
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="No se puede eliminar el banco porque tiene cuentas o tarjetas asociadas",
        ) from exc