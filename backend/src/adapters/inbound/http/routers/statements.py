import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.routers.transactions import _build_fingerprint
from src.adapters.inbound.http.schemas.statements import (
    StatementImportCreate,
    StatementImportResponse,
)
from src.adapters.outbound.persistence.balance import should_affect_balance
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    PaymentCardModel,
    UserModel,
)
from src.adapters.outbound.persistence.models.transactions import (
    StatementImportModel,
    TransactionModel,
)
from src.adapters.outbound.persistence.reconciliation import (
    enrich_transaction_from_pdf,
    find_fuzzy_duplicate_transaction,
)
from src.domain.enums import TransactionType

router = APIRouter(prefix="/statements", tags=["Statements"])


@router.post(
    "/import",
    response_model=StatementImportResponse,
    status_code=status.HTTP_201_CREATED,
)
def import_statement(
    payload: StatementImportCreate,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> StatementImportResponse:
    # 1. Evitar re-importar exactamente el mismo PDF
    existing_import = db.scalar(
        select(StatementImportModel).where(
            StatementImportModel.user_id == current_user.id,
            StatementImportModel.file_hash == payload.file_hash,
        )
    )
    if existing_import:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Este estado de cuenta (file_hash) ya fue importado previamente",
        )

    # 2. Validar pertenencia de cuenta o tarjeta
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

    # 3. Registrar cabecera de importación
    statement = StatementImportModel(
        user_id=current_user.id,
        account_id=payload.account_id,
        card_id=payload.card_id,
        file_hash=payload.file_hash,
        statement_period=payload.statement_period,
        records_imported=0,
        status="processing",
    )
    db.add(statement)
    db.flush()

    # 4. Pre-cargar huellas existentes del usuario para evitar duplicados individuales
    existing_hashes = set(
        db.scalars(
            select(TransactionModel.fingerprint_hash).where(
                TransactionModel.user_id == current_user.id
            )
        ).all()
    )

    imported_count = 0
    skipped_count = 0
    balance_updated_count = 0
    historical_count = 0
    matched_gmail_ids: set[uuid.UUID] = set()

    for item in payload.transactions:
        fp = _build_fingerprint(
            user_id=current_user.id,
            target_id=target_id,
            tx_date=item.transaction_date,
            amount=item.amount,
            tx_type=item.transaction_type,
            description=item.description,
            reference_number=item.reference_number,
        )
        if fp in existing_hashes:
            skipped_count += 1
            continue

        # Conciliación 1-a-1 con movimientos ya registrados por Gmail (±2 días, mismo monto),
        # incluyendo transferencias internas (expense <-> transfer_out, income <-> transfer_in).
        matching_types = (
            [TransactionType.EXPENSE.value, TransactionType.TRANSFER_OUT.value]
            if item.transaction_type == TransactionType.EXPENSE.value
            else [TransactionType.INCOME.value, TransactionType.TRANSFER_IN.value]
        )
        gmail_match = find_fuzzy_duplicate_transaction(
            db,
            user_id=current_user.id,
            amount=item.amount,
            transaction_date=item.transaction_date,
            transaction_type=item.transaction_type,
            allowed_types=matching_types,
            account_id=payload.account_id,
            card_id=payload.card_id,
            reference_number=item.reference_number,
            sources=["gmail"],
            exclude_ids=matched_gmail_ids,
        )
        if gmail_match is not None:
            matched_gmail_ids.add(gmail_match.id)
            enrich_transaction_from_pdf(
                gmail_match,
                import_id=statement.id,
                pdf_description=item.description,
                pdf_reference=item.reference_number,
                account_id=payload.account_id,
                card_id=payload.card_id,
            )
            skipped_count += 1
            continue

        existing_hashes.add(fp)
        affects = (
            should_affect_balance(
                mode=payload.balance_impact_mode,
                tx_date=item.transaction_date,
                balance_as_of_date=getattr(account, "balance_as_of_date", None),
            )
            if account is not None
            else False
        )
        tx = TransactionModel(
            user_id=current_user.id,
            account_id=payload.account_id,
            card_id=payload.card_id,
            import_id=statement.id,
            transaction_date=item.transaction_date,
            reference_number=item.reference_number,
            description=item.description.strip(),
            amount=item.amount,
            currency="USD",
            transaction_type=item.transaction_type,
            source="pdf_import",
            affects_balance=affects,
            installment_current=item.installment_current,
            installment_total=item.installment_total,
            fingerprint_hash=fp,
        )
        db.add(tx)

        if account is not None:
            if affects:
                if item.transaction_type == TransactionType.INCOME.value:
                    account.current_balance += item.amount
                else:
                    account.current_balance -= item.amount
                balance_updated_count += 1
            else:
                historical_count += 1

        imported_count += 1

    statement.records_imported = imported_count
    statement.status = "completed"
    db.commit()
    db.refresh(statement)

    return StatementImportResponse(
        id=statement.id,
        file_hash=statement.file_hash,
        statement_period=statement.statement_period,
        records_imported=imported_count,
        records_skipped=skipped_count,
        balance_updated_count=balance_updated_count,
        historical_count=historical_count,
        status=statement.status,
        imported_at=statement.imported_at,
    )