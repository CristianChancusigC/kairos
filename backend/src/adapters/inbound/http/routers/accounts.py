import uuid
from datetime import date

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, select, update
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
    PaymentCardModel,
    UserModel,
)
from src.adapters.outbound.persistence.models.planning import FinancialGoalModel
from src.adapters.outbound.persistence.models.transactions import (
    StatementImportModel,
    TransactionModel,
)

router = APIRouter(prefix="/accounts", tags=["Accounts"])


def _assert_unique_account(
    db: Session,
    user_id: uuid.UUID,
    bank_id: uuid.UUID,
    name: str,
    masked_number: str,
    exclude_id: uuid.UUID | None = None,
) -> None:
    stmt = select(FinancialAccountModel).where(
        FinancialAccountModel.user_id == user_id,
        FinancialAccountModel.bank_id == bank_id,
        (func.lower(FinancialAccountModel.masked_number) == masked_number.strip().lower())
        | (func.lower(FinancialAccountModel.name) == name.strip().lower()),
    )
    if exclude_id:
        stmt = stmt.where(FinancialAccountModel.id != exclude_id)

    if db.scalar(stmt.limit(1)):
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe una cuenta con el mismo nombre o número en este banco",
        )


def _get_bank(db: Session, user_id: uuid.UUID, bank_id: uuid.UUID) -> BankModel:
    bank = db.scalar(
        select(BankModel).where(BankModel.id == bank_id, BankModel.user_id == user_id)
    )
    if not bank:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Banco no encontrado"
        )
    return bank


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
    _get_bank(db, current_user.id, payload.bank_id)
    _assert_unique_account(
        db, current_user.id, payload.bank_id, payload.name, payload.masked_number
    )

    account = FinancialAccountModel(
        user_id=current_user.id,
        bank_id=payload.bank_id,
        name=payload.name.strip(),
        account_type=payload.account_type,
        masked_number=payload.masked_number.strip(),
        purpose=payload.purpose.strip() if payload.purpose else None,
        current_balance=payload.current_balance,
        balance_as_of_date=payload.balance_as_of_date or date.today(),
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

    updates = payload.model_dump(exclude_unset=True)
    bank_id = updates.get("bank_id") or account.bank_id
    if "bank_id" in updates:
        if updates["bank_id"] is None:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="El banco no puede estar vacío",
            )
        _get_bank(db, current_user.id, bank_id)

    _assert_unique_account(
        db,
        current_user.id,
        bank_id,
        updates.get("name") or account.name,
        updates.get("masked_number") or account.masked_number,
        exclude_id=account.id,
    )

    balance_changed = (
        "current_balance" in updates
        and updates["current_balance"] is not None
        and updates["current_balance"] != account.current_balance
    )
    for field, value in updates.items():
        setattr(account, field, value.strip() if isinstance(value, str) else value)

    if (balance_changed or account.balance_as_of_date is None) and (
        "balance_as_of_date" not in updates or updates["balance_as_of_date"] is None
    ):
        account.balance_as_of_date = date.today()

    db.commit()
    db.refresh(account)
    return account


@router.delete("/{account_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_account(
    account_id: uuid.UUID,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
    replacement_account_id: uuid.UUID | None = Query(default=None),
    delete_data: bool = Query(default=False),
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
    if replacement_account_id and delete_data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Elige transferir los datos o eliminarlos, no ambas opciones",
        )

    tx_filter = (
        TransactionModel.user_id == current_user.id,
        TransactionModel.account_id == account_id,
    )
    has_tx = db.scalar(select(func.count()).select_from(TransactionModel).where(*tx_filter))
    has_cards = db.scalar(
        select(func.count())
        .select_from(PaymentCardModel)
        .where(
            PaymentCardModel.user_id == current_user.id,
            PaymentCardModel.linked_account_id == account_id,
        )
    )

    if replacement_account_id:
        if replacement_account_id == account_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="La cuenta de destino no puede ser la misma",
            )
        target = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == replacement_account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not target:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta de destino no encontrada",
            )

        db.execute(
            update(TransactionModel).where(*tx_filter).values(account_id=target.id)
        )
        db.execute(
            update(PaymentCardModel)
            .where(
                PaymentCardModel.user_id == current_user.id,
                PaymentCardModel.linked_account_id == account_id,
            )
            .values(linked_account_id=target.id)
        )
        db.execute(
            update(FinancialGoalModel)
            .where(
                FinancialGoalModel.user_id == current_user.id,
                FinancialGoalModel.linked_account_id == account_id,
            )
            .values(linked_account_id=target.id)
        )
        db.execute(
            update(StatementImportModel)
            .where(
                StatementImportModel.user_id == current_user.id,
                StatementImportModel.account_id == account_id,
            )
            .values(account_id=target.id)
        )
        target.current_balance += account.current_balance
    elif delete_data:
        db.execute(delete(TransactionModel).where(*tx_filter))
        db.execute(
            delete(StatementImportModel).where(
                StatementImportModel.user_id == current_user.id,
                StatementImportModel.account_id == account_id,
            )
        )
    elif has_tx or has_cards:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "La cuenta tiene movimientos o tarjetas asociadas: "
                "transfiérelos a otra cuenta o elimina también sus datos"
            ),
        )

    db.delete(account)
    db.commit()