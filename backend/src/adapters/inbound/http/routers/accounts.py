import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.financial_entities import (
    AccountCreate,
    AccountResponse,
    AccountUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    BankModel,
    FinancialAccountModel,
    UserModel,
)

router = APIRouter(prefix="/accounts", tags=["Accounts"])


@router.get("", response_model=list[AccountResponse])
def list_accounts(
    only_active: bool = True,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[FinancialAccountModel]:
    stmt = select(FinancialAccountModel).where(
        FinancialAccountModel.user_id == current_user.id
    )
    if only_active:
        stmt = stmt.where(FinancialAccountModel.is_active.is_(True))
    return list(db.scalars(stmt.order_by(FinancialAccountModel.name)).all())


@router.post("", response_model=AccountResponse, status_code=status.HTTP_201_CREATED)
def create_account(
    payload: AccountCreate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FinancialAccountModel:
    bank = db.scalar(
        select(BankModel).where(
            BankModel.id == payload.bank_id, BankModel.user_id == current_user.id
        )
    )
    if not bank:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Banco no encontrado"
        )

    account = FinancialAccountModel(
        user_id=current_user.id,
        bank_id=payload.bank_id,
        name=payload.name.strip(),
        account_type=payload.account_type,
        masked_number=payload.masked_number.strip(),
        purpose=payload.purpose.strip() if payload.purpose else None,
        current_balance=payload.current_balance,
    )
    db.add(account)
    db.commit()
    db.refresh(account)
    return account


@router.patch("/{account_id}", response_model=AccountResponse)
def update_account(
    account_id: uuid.UUID,
    payload: AccountUpdate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> FinancialAccountModel:
    account = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    if not account:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Cuenta no encontrada"
        )

    for field, value in payload.model_dump(exclude_unset=True).items():
        setattr(account, field, value.strip() if isinstance(value, str) else value)

    db.commit()
    db.refresh(account)
    return account


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(
    account_id: uuid.UUID,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    account = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    if not account:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Cuenta no encontrada"
        )

    db.delete(account)
    db.commit()