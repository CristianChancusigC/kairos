import uuid
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func, select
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
    TransferGroupModel,
)
from src.adapters.outbound.persistence.reconciliation import (
    enrich_transaction_from_pdf,
    find_fuzzy_duplicate_transaction,
    is_generic_gloss,
)
from src.domain.enums import TransactionType

router = APIRouter(prefix="/statements", tags=["Statements"])


def _q2(val: Decimal) -> Decimal:
    return val.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _apply_account_delta(
    account: FinancialAccountModel, tx_type: str, amount: Decimal
) -> None:
    if tx_type in (TransactionType.INCOME.value, TransactionType.TRANSFER_IN.value):
        account.current_balance += amount
    elif tx_type in (
        TransactionType.EXPENSE.value,
        TransactionType.TRANSFER_OUT.value,
        TransactionType.CARD_PAYMENT.value,
    ):
        account.current_balance -= amount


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
    # 1. Evitar re-importar exactamente el mismo PDF (si el usuario borró todos sus
    #    movimientos previos, liberamos el registro huérfano para permitir re-importar)
    existing_import = db.scalar(
        select(StatementImportModel).where(
            StatementImportModel.user_id == current_user.id,
            StatementImportModel.file_hash == payload.file_hash,
        )
    )
    if existing_import:
        linked_tx_count = int(
            db.scalar(
                select(func.count(TransactionModel.id)).where(
                    TransactionModel.user_id == current_user.id,
                    TransactionModel.import_id == existing_import.id,
                )
            )
            or 0
        )
        if linked_tx_count > 0:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Este estado de cuenta (file_hash) ya fue importado previamente",
            )
        db.delete(existing_import)
        db.flush()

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

    # Pre-cargar cuentas contraparte referenciadas en traspasos internos del lote
    counterpart_ids = {
        item.counterpart_account_id
        for item in payload.transactions
        if item.counterpart_account_id is not None
    }
    counterpart_accounts: dict[uuid.UUID, FinancialAccountModel] = {}
    if counterpart_ids:
        found_counterparts = list(
            db.scalars(
                select(FinancialAccountModel).where(
                    FinancialAccountModel.user_id == current_user.id,
                    FinancialAccountModel.id.in_(counterpart_ids),
                )
            ).all()
        )
        counterpart_accounts = {acc.id: acc for acc in found_counterparts}
        if len(counterpart_accounts) != len(counterpart_ids):
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Una cuenta destino de traspaso interno no existe",
            )

    target_id = payload.account_id or payload.card_id
    assert target_id is not None

    # 3. Registrar cabecera de importación (incluyendo saldos oficiales del PDF si existen)
    statement = StatementImportModel(
        user_id=current_user.id,
        account_id=payload.account_id,
        card_id=payload.card_id,
        file_hash=payload.file_hash,
        statement_period=payload.statement_period,
        period_start=payload.period_start,
        period_end=payload.period_end,
        opening_balance=payload.opening_balance,
        closing_balance=payload.closing_balance,
        minimum_payment=payload.minimum_payment,
        payment_due_date=payload.payment_due_date,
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
    needs_review_count = 0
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

        # Conciliación 1-a-1 con movimientos ya registrados por Gmail (±2 días, mismo monto)
        is_outgoing = item.transaction_type in (
            TransactionType.EXPENSE.value,
            TransactionType.TRANSFER_OUT.value,
            TransactionType.CARD_PAYMENT.value,
        )
        matching_types = (
            [
                TransactionType.EXPENSE.value,
                TransactionType.TRANSFER_OUT.value,
                TransactionType.CARD_PAYMENT.value,
            ]
            if is_outgoing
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
            was_unassigned = enrich_transaction_from_pdf(
                gmail_match,
                import_id=statement.id,
                pdf_description=item.description,
                pdf_reference=item.reference_number,
                account_id=payload.account_id,
                card_id=payload.card_id,
            )
            # Si el PDF identifica un pago de tarjeta que entró como gasto genérico, actualizar su tipo
            if (
                item.transaction_type == TransactionType.CARD_PAYMENT.value
                and gmail_match.transaction_type == TransactionType.EXPENSE.value
            ):
                gmail_match.transaction_type = TransactionType.CARD_PAYMENT.value

            # Si el correo no tenía cuenta asignada (y por tanto no había tocado el saldo),
            # aplicamos el efecto sobre la cuenta ahora que el PDF la confirmó.
            if (
                was_unassigned
                and account is not None
                and not getattr(gmail_match, "affects_balance", False)
            ):
                affects_matched = should_affect_balance(
                    mode=payload.balance_impact_mode,
                    tx_date=item.transaction_date,
                    balance_as_of_date=getattr(account, "balance_as_of_date", None),
                )
                if affects_matched:
                    _apply_account_delta(
                        account, gmail_match.transaction_type, gmail_match.amount
                    )
                    gmail_match.affects_balance = True
                    balance_updated_count += 1

            skipped_count += 1
            continue

        # Traspaso interno explícito con cuenta contraparte (ej. Cuenta Principal <-> Flexible)
        if (
            account is not None
            and item.counterpart_account_id is not None
            and item.counterpart_account_id != account.id
            and item.transaction_type
            in (TransactionType.TRANSFER_OUT.value, TransactionType.TRANSFER_IN.value)
        ):
            counter_acc = counterpart_accounts[item.counterpart_account_id]
            counter_type = (
                TransactionType.TRANSFER_IN.value
                if item.transaction_type == TransactionType.TRANSFER_OUT.value
                else TransactionType.TRANSFER_OUT.value
            )
            group = TransferGroupModel(
                user_id=current_user.id,
                group_type="internal_transfer",
                notes=item.description.strip()[:255],
            )
            db.add(group)
            db.flush()

            affects_main = should_affect_balance(
                mode=payload.balance_impact_mode,
                tx_date=item.transaction_date,
                balance_as_of_date=getattr(account, "balance_as_of_date", None),
            )
            affects_counter = should_affect_balance(
                mode=payload.balance_impact_mode,
                tx_date=item.transaction_date,
                balance_as_of_date=getattr(counter_acc, "balance_as_of_date", None),
            )
            fp_counter = _build_fingerprint(
                user_id=current_user.id,
                target_id=counter_acc.id,
                tx_date=item.transaction_date,
                amount=item.amount,
                tx_type=counter_type,
                description=item.description,
                reference_number=item.reference_number or str(group.id),
            )

            tx_main = TransactionModel(
                user_id=current_user.id,
                account_id=account.id,
                import_id=statement.id,
                transfer_group_id=group.id,
                transaction_date=item.transaction_date,
                reference_number=item.reference_number,
                description=item.description.strip(),
                amount=item.amount,
                currency="USD",
                transaction_type=item.transaction_type,
                source="pdf_import",
                affects_balance=affects_main,
                needs_review=False,
                fingerprint_hash=fp,
            )
            db.add(tx_main)
            existing_hashes.add(fp)
            if affects_main:
                _apply_account_delta(account, item.transaction_type, item.amount)
                balance_updated_count += 1
            else:
                historical_count += 1

            if fp_counter not in existing_hashes:
                tx_counter = TransactionModel(
                    user_id=current_user.id,
                    account_id=counter_acc.id,
                    import_id=statement.id,
                    transfer_group_id=group.id,
                    transaction_date=item.transaction_date,
                    reference_number=item.reference_number,
                    description=item.description.strip(),
                    amount=item.amount,
                    currency="USD",
                    transaction_type=counter_type,
                    source="pdf_import",
                    affects_balance=affects_counter,
                    needs_review=False,
                    fingerprint_hash=fp_counter,
                )
                db.add(tx_counter)
                existing_hashes.add(fp_counter)
                if affects_counter:
                    _apply_account_delta(counter_acc, counter_type, item.amount)

            imported_count += 1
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
        # Marcar para revisión rápida las glosas genéricas sin correo (ej. TRANSFERENCIA INTERNET)
        flagged_review = bool(
            item.needs_review
            or (
                account is not None
                and item.transaction_type
                in (TransactionType.INCOME.value, TransactionType.EXPENSE.value)
                and is_generic_gloss(item.description)
            )
        )
        if flagged_review:
            needs_review_count += 1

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
            needs_review=flagged_review,
            installment_current=item.installment_current,
            installment_total=item.installment_total,
            fingerprint_hash=fp,
        )
        db.add(tx)

        if account is not None:
            if affects:
                _apply_account_delta(account, item.transaction_type, item.amount)
                balance_updated_count += 1
            else:
                historical_count += 1

        imported_count += 1

    statement.records_imported = imported_count
    statement.status = "completed"
    db.commit()
    db.refresh(statement)

    pdf_closing = _q2(payload.closing_balance) if payload.closing_balance is not None else None
    acc_after = _q2(account.current_balance) if account is not None else None
    discrepancy = (
        _q2(acc_after - pdf_closing)
        if (acc_after is not None and pdf_closing is not None)
        else None
    )

    return StatementImportResponse(
        id=statement.id,
        file_hash=statement.file_hash,
        statement_period=statement.statement_period,
        records_imported=imported_count,
        records_skipped=skipped_count,
        balance_updated_count=balance_updated_count,
        historical_count=historical_count,
        needs_review_count=needs_review_count,
        pdf_closing_balance=pdf_closing,
        account_balance_after=acc_after,
        balance_discrepancy=discrepancy,
        status=statement.status,
        imported_at=statement.imported_at,
    )