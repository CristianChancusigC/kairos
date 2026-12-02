import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.financial_entities import (
    CardCreate,
    CardResponse,
    CardUpdate,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    BankModel,
    FinancialAccountModel,
    PaymentCardModel,
    UserModel,
)

router = APIRouter(prefix="/cards", tags=["Cards"])


@router.get("", response_model=list[CardResponse])
def list_cards(
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[PaymentCardModel]:
    stmt = (
        select(PaymentCardModel)
        .where(PaymentCardModel.user_id == current_user.id)
        .order_by(PaymentCardModel.name)
    )
    return list(db.scalars(stmt).all())


@router.post("", response_model=CardResponse, status_code=status.HTTP_201_CREATED)
def create_card(
    payload: CardCreate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PaymentCardModel:
    bank = db.scalar(
        select(BankModel).where(
            BankModel.id == payload.bank_id, BankModel.user_id == current_user.id
        )
    )
    if not bank:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Banco no encontrado"
        )

    if payload.linked_account_id:
        account = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == payload.linked_account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not account:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta vinculada no encontrada",
            )

    card = PaymentCardModel(
        user_id=current_user.id,
        bank_id=payload.bank_id,
        linked_account_id=payload.linked_account_id,
        name=payload.name.strip(),
        card_type=payload.card_type,
        masked_number=payload.masked_number.strip(),
        credit_limit=payload.credit_limit,
        cutoff_day=payload.cutoff_day,
        payment_due_day=payload.payment_due_day,
    )
    db.add(card)
    db.commit()
    db.refresh(card)
    return card


@router.patch("/{card_id}", response_model=CardResponse)
def update_card(
    card_id: uuid.UUID,
    payload: CardUpdate,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PaymentCardModel:
    card = db.scalar(
        select(PaymentCardModel).where(
            PaymentCardModel.id == card_id, PaymentCardModel.user_id == current_user.id
        )
    )
    if not card:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Tarjeta no encontrada"
        )

    updates = payload.model_dump(exclude_unset=True)
    if updates.get("linked_account_id"):
        account = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == updates["linked_account_id"],
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not account:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta vinculada no encontrada",
            )

    for field, value in updates.items():
        setattr(card, field, value.strip() if isinstance(value, str) else value)

    db.commit()
    db.refresh(card)
    return card


@router.delete("/{card_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_card(
    card_id: uuid.UUID,
    current_user: UserModel = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    card = db.scalar(
        select(PaymentCardModel).where(
            PaymentCardModel.id == card_id, PaymentCardModel.user_id == current_user.id
        )
    )
    if not card:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Tarjeta no encontrada"
        )

    db.delete(card)
    db.commit()