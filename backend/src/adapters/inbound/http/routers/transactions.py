import hashlib
import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import delete, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.transactions import (
    TransactionBulkDelete,
    TransactionBulkDeleteResponse,
    TransactionCategoryUpdate,
    TransactionCreate,
    TransactionReclassifyRequest,
    TransactionResponse,
    TransferCreate,
    TransferResponse,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.email_sync import (
    ProcessedEmailMessageModel,
)
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    PaymentCardModel,
    UserModel,
)
from src.adapters.outbound.persistence.models.transactions import (
    StatementImportModel,
    TransactionModel,
    TransferGroupModel,
)
from src.domain.enums import TransactionType

router = APIRouter(prefix="/transactions", tags=["Transactions"])


def _build_fingerprint(
    user_id: uuid.UUID,
    target_id: uuid.UUID,
    tx_date: date,
    amount: Decimal,
    tx_type: str,
    description: str,
    reference_number: str | None = None,
) -> str:
    raw = "|".join(
        [
            str(user_id),
            str(target_id),
            tx_date.isoformat(),
            f"{amount:.2f}",
            tx_type,
            description.strip().lower(),
            (reference_number or "").strip().lower(),
        ]
    )
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


@router.get("", response_model=list[TransactionResponse])
def list_transactions(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    account_id: uuid.UUID | None = None,
    card_id: uuid.UUID | None = None,
    category_id: uuid.UUID | None = None,
    start_date: date | None = None,
    end_date: date | None = None,
    limit: int = Query(default=500, ge=1, le=2000),
) -> list[TransactionModel]:
    stmt = select(TransactionModel).where(TransactionModel.user_id == current_user.id)
    if account_id:
        stmt = stmt.where(TransactionModel.account_id == account_id)
    if card_id:
        stmt = stmt.where(TransactionModel.card_id == card_id)
    if category_id:
        stmt = stmt.where(TransactionModel.category_id == category_id)
    if start_date:
        stmt = stmt.where(TransactionModel.transaction_date >= start_date)
    if end_date:
        stmt = stmt.where(TransactionModel.transaction_date <= end_date)

    stmt = stmt.order_by(
        TransactionModel.transaction_date.desc(),
        TransactionModel.created_at.desc(),
    ).limit(limit)
    return list(db.scalars(stmt).all())


@router.post("", response_model=TransactionResponse, status_code=status.HTTP_201_CREATED)
def create_transaction(
    payload: TransactionCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TransactionModel:
    account: FinancialAccountModel | None = None
    if payload.account_id:
        account = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == payload.account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not account:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Cuenta no encontrada"
            )

    if payload.card_id:
        card = db.scalar(
            select(PaymentCardModel).where(
                PaymentCardModel.id == payload.card_id,
                PaymentCardModel.user_id == current_user.id,
            )
        )
        if not card:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND, detail="Tarjeta no encontrada"
            )

    target_id = payload.account_id or payload.card_id
    assert target_id is not None

    fingerprint = _build_fingerprint(
        user_id=current_user.id,
        target_id=target_id,
        tx_date=payload.transaction_date,
        amount=payload.amount,
        tx_type=payload.transaction_type,
        description=payload.description,
        reference_number=payload.reference_number,
    )

    tx = TransactionModel(
        user_id=current_user.id,
        account_id=payload.account_id,
        card_id=payload.card_id,
        category_id=payload.category_id,
        transaction_date=payload.transaction_date,
        reference_number=payload.reference_number,
        description=payload.description.strip(),
        amount=payload.amount,
        currency=payload.currency.upper(),
        transaction_type=payload.transaction_type,
        source="manual",
        affects_balance=bool(payload.affects_balance and account is not None),
        fingerprint_hash=fingerprint,
        notes=payload.notes,
    )
    db.add(tx)

    if account and payload.affects_balance:
        if payload.transaction_type == TransactionType.INCOME:
            account.current_balance += payload.amount
        else:
            account.current_balance -= payload.amount

    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Movimiento duplicado (fingerprint_hash ya existe)",
        ) from exc

    db.refresh(tx)
    return tx


@router.post(
    "/transfer", response_model=TransferResponse, status_code=status.HTTP_201_CREATED
)
def create_internal_transfer(
    payload: TransferCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TransferResponse:
    from_acc = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == payload.from_account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    to_acc = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == payload.to_account_id,
            FinancialAccountModel.user_id == current_user.id,
        )
    )
    if not from_acc or not to_acc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Cuenta de origen o destino no encontrada",
        )

    group = TransferGroupModel(
        user_id=current_user.id,
        group_type="internal_transfer",
        notes=payload.notes,
    )
    db.add(group)
    db.flush()

    outgoing = TransactionModel(
        user_id=current_user.id,
        account_id=from_acc.id,
        transfer_group_id=group.id,
        transaction_date=payload.transaction_date,
        description=payload.description.strip(),
        amount=payload.amount,
        currency="USD",
        transaction_type=TransactionType.TRANSFER_OUT,
        source="manual",
        fingerprint_hash=_build_fingerprint(
            current_user.id,
            from_acc.id,
            payload.transaction_date,
            payload.amount,
            TransactionType.TRANSFER_OUT,
            payload.description,
            str(group.id),
        ),
        notes=payload.notes,
    )
    incoming = TransactionModel(
        user_id=current_user.id,
        account_id=to_acc.id,
        transfer_group_id=group.id,
        transaction_date=payload.transaction_date,
        description=payload.description.strip(),
        amount=payload.amount,
        currency="USD",
        transaction_type=TransactionType.TRANSFER_IN,
        source="manual",
        fingerprint_hash=_build_fingerprint(
            current_user.id,
            to_acc.id,
            payload.transaction_date,
            payload.amount,
            TransactionType.TRANSFER_IN,
            payload.description,
            str(group.id),
        ),
        notes=payload.notes,
    )

    from_acc.current_balance -= payload.amount
    to_acc.current_balance += payload.amount

    db.add_all([outgoing, incoming])
    db.commit()
    db.refresh(outgoing)
    db.refresh(incoming)

    return TransferResponse(
        transfer_group_id=group.id,
        outgoing=TransactionResponse.model_validate(outgoing),
        incoming=TransactionResponse.model_validate(incoming),
    )


def _revert_balance(db: Session, user_id: uuid.UUID, tx: TransactionModel) -> None:
    if not tx.account_id or not getattr(tx, "affects_balance", True):
        return
    account = db.scalar(
        select(FinancialAccountModel).where(
            FinancialAccountModel.id == tx.account_id,
            FinancialAccountModel.user_id == user_id,
        )
    )
    if not account:
        return
    if tx.transaction_type in (TransactionType.INCOME, TransactionType.TRANSFER_IN):
        account.current_balance -= tx.amount
    elif tx.transaction_type in (
        TransactionType.EXPENSE,
        TransactionType.TRANSFER_OUT,
        TransactionType.CARD_PAYMENT,
    ):
        account.current_balance += tx.amount


def _cleanup_orphan_statement_imports(
    db: Session, user_id: uuid.UUID, import_ids: set[uuid.UUID]
) -> None:
    """Elimina cabeceras de PDF cuyas transacciones fueron borradas por completo para permitir re-importar."""
    for imp_id in import_ids:
        remaining = int(
            db.scalar(
                select(func.count(TransactionModel.id)).where(
                    TransactionModel.user_id == user_id,
                    TransactionModel.import_id == imp_id,
                )
            )
            or 0
        )
        if remaining == 0:
            db.execute(
                delete(StatementImportModel).where(
                    StatementImportModel.user_id == user_id,
                    StatementImportModel.id == imp_id,
                )
            )


@router.post("/bulk-delete", response_model=TransactionBulkDeleteResponse)
def bulk_delete_transactions(
    payload: TransactionBulkDelete,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TransactionBulkDeleteResponse:
    txs = list(
        db.scalars(
            select(TransactionModel).where(
                TransactionModel.id.in_(set(payload.ids)),
                TransactionModel.user_id == current_user.id,
            )
        ).all()
    )
    tx_ids = [tx.id for tx in txs]
    affected_import_ids = {tx.import_id for tx in txs if tx.import_id is not None}
    if tx_ids:
        # Libera correos de Gmail vinculados a los movimientos eliminados para que puedan re-importarse
        db.execute(
            delete(ProcessedEmailMessageModel).where(
                ProcessedEmailMessageModel.user_id == current_user.id,
                ProcessedEmailMessageModel.transaction_id.in_(tx_ids),
            )
        )
    for tx in txs:
        _revert_balance(db, current_user.id, tx)
        db.delete(tx)
    db.flush()
    if affected_import_ids:
        _cleanup_orphan_statement_imports(db, current_user.id, affected_import_ids)
    db.commit()
    return TransactionBulkDeleteResponse(deleted=len(txs))


@router.delete("/{transaction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_transaction(
    transaction_id: uuid.UUID,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> None:
    tx = db.scalar(
        select(TransactionModel).where(
            TransactionModel.id == transaction_id,
            TransactionModel.user_id == current_user.id,
        )
    )
    if not tx:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Movimiento no encontrado"
        )

    import_id = tx.import_id
    db.execute(
        delete(ProcessedEmailMessageModel).where(
            ProcessedEmailMessageModel.user_id == current_user.id,
            ProcessedEmailMessageModel.transaction_id == tx.id,
        )
    )
    _revert_balance(db, current_user.id, tx)
    db.delete(tx)
    db.flush()
    if import_id is not None:
        _cleanup_orphan_statement_imports(db, current_user.id, {import_id})
    db.commit()

@router.patch("/{transaction_id}/category", response_model=TransactionResponse)
def update_transaction_category(
    transaction_id: uuid.UUID,
    payload: TransactionCategoryUpdate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TransactionModel:
    tx = db.scalar(
        select(TransactionModel).where(
            TransactionModel.id == transaction_id,
            TransactionModel.user_id == current_user.id,
        )
    )
    if not tx:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Movimiento no encontrado"
        )

    tx.category_id = payload.category_id
    db.commit()
    db.refresh(tx)
    return tx


@router.post("/{transaction_id}/reclassify", response_model=TransactionResponse)
def reclassify_transaction(
    transaction_id: uuid.UUID,
    payload: TransactionReclassifyRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> TransactionModel:
    """Reclasifica un movimiento existente (ej. TRANSFERENCIA INTERNET -> traspaso interno o pago de tarjeta)."""
    tx = db.scalar(
        select(TransactionModel).where(
            TransactionModel.id == transaction_id,
            TransactionModel.user_id == current_user.id,
        )
    )
    if not tx:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND, detail="Movimiento no encontrado"
        )

    if payload.description is not None and payload.description.strip():
        tx.description = payload.description.strip()[:255]
    if payload.notes is not None:
        tx.notes = payload.notes.strip()[:500] or None

    if payload.target_type == "transfer":
        if not tx.account_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Solo los movimientos de cuentas bancarias pueden convertirse en traspaso interno.",
            )
        if not payload.counterpart_account_id or payload.counterpart_account_id == tx.account_id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Selecciona una cuenta contraparte distinta a la cuenta origen.",
            )
        counter_acc = db.scalar(
            select(FinancialAccountModel).where(
                FinancialAccountModel.id == payload.counterpart_account_id,
                FinancialAccountModel.user_id == current_user.id,
            )
        )
        if not counter_acc:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Cuenta contraparte no encontrada.",
            )

        was_incoming = tx.transaction_type in (
            TransactionType.INCOME,
            TransactionType.TRANSFER_IN,
        )
        tx.transaction_type = (
            TransactionType.TRANSFER_IN.value
            if was_incoming
            else TransactionType.TRANSFER_OUT.value
        )
        tx.category_id = None
        tx.needs_review = False

        if tx.transfer_group_id is None:
            group = TransferGroupModel(
                user_id=current_user.id,
                group_type="internal_transfer",
                notes=tx.description[:255],
            )
            db.add(group)
            db.flush()
            tx.transfer_group_id = group.id

            counter_type = (
                TransactionType.TRANSFER_OUT.value
                if was_incoming
                else TransactionType.TRANSFER_IN.value
            )
            counter_affects = bool(
                tx.affects_balance and payload.update_counterpart_balance
            )
            counter_tx = TransactionModel(
                user_id=current_user.id,
                account_id=counter_acc.id,
                transfer_group_id=group.id,
                transaction_date=tx.transaction_date,
                reference_number=tx.reference_number,
                description=tx.description,
                amount=tx.amount,
                currency=tx.currency,
                transaction_type=counter_type,
                source=tx.source,
                affects_balance=counter_affects,
                needs_review=False,
                fingerprint_hash=_build_fingerprint(
                    current_user.id,
                    counter_acc.id,
                    tx.transaction_date,
                    tx.amount,
                    counter_type,
                    tx.description,
                    str(group.id),
                ),
                notes=tx.notes,
            )
            db.add(counter_tx)
            if counter_affects:
                if counter_type == TransactionType.TRANSFER_IN.value:
                    counter_acc.current_balance += tx.amount
                else:
                    counter_acc.current_balance -= tx.amount

        db.commit()
        db.refresh(tx)
        return tx

    if payload.target_type == "card_payment":
        tx.transaction_type = TransactionType.CARD_PAYMENT.value
        tx.category_id = None
        tx.needs_review = False
        db.commit()
        db.refresh(tx)
        return tx

    # Confirmar como gasto o ingreso normal
    tx.transaction_type = payload.target_type
    tx.needs_review = False
    db.commit()
    db.refresh(tx)
    return tx