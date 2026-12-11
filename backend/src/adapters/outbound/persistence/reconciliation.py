import uuid
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.outbound.persistence.models.transactions import TransactionModel

GENERIC_EMAIL_DESCRIPTIONS = frozenset(
    {"transferencia bancaria", "consumo con tarjeta"}
)


def find_fuzzy_duplicate_transaction(
    db: Session,
    *,
    user_id: uuid.UUID,
    amount: Decimal,
    transaction_date: date,
    transaction_type: str,
    allowed_types: list[str] | None = None,
    account_id: uuid.UUID | None = None,
    card_id: uuid.UUID | None = None,
    reference_number: str | None = None,
    sources: list[str] | None = None,
    exclude_ids: set[uuid.UUID] | None = None,
    window_days: int = 2,
) -> TransactionModel | None:
    """
    Busca una coincidencia 1-a-1 por monto exacto, tipo y fecha (±2 días)
    para evitar duplicados entre correos de Gmail y estados de cuenta PDF.
    """
    start_date = transaction_date - timedelta(days=window_days)
    end_date = transaction_date + timedelta(days=window_days)
    types_to_match = allowed_types if allowed_types else [transaction_type]

    stmt = select(TransactionModel).where(
        TransactionModel.user_id == user_id,
        TransactionModel.amount == amount,
        TransactionModel.transaction_type.in_(types_to_match),
        TransactionModel.transaction_date >= start_date,
        TransactionModel.transaction_date <= end_date,
    )
    if sources:
        stmt = stmt.where(TransactionModel.source.in_(sources))

    candidates = list(db.scalars(stmt).all())
    if not candidates:
        return None

    excluded = exclude_ids or set()
    filtered: list[TransactionModel] = []
    for tx in candidates:
        if tx.id in excluded:
            continue
        # Si ambos tienen cuenta/tarjeta asignada, deben coincidir para evitar falsos positivos.
        if account_id and tx.account_id and tx.account_id != account_id:
            continue
        if card_id and tx.card_id and tx.card_id != card_id:
            continue
        if account_id and tx.card_id and not tx.account_id:
            continue
        if card_id and tx.account_id and not tx.card_id:
            continue
        filtered.append(tx)

    if not filtered:
        return None

    ref_clean = reference_number.strip() if reference_number else None

    def score(tx: TransactionModel) -> tuple[int, int, int]:
        ref_rank = 0 if (ref_clean and tx.reference_number == ref_clean) else 1
        target_rank = (
            0
            if (
                (account_id and tx.account_id == account_id)
                or (card_id and tx.card_id == card_id)
            )
            else 1
        )
        date_diff = abs((tx.transaction_date - transaction_date).days)
        return (ref_rank, target_rank, date_diff)

    filtered.sort(key=score)
    return filtered[0]


def enrich_transaction_from_pdf(
    existing: TransactionModel,
    *,
    import_id: uuid.UUID,
    pdf_description: str,
    pdf_reference: str | None,
    account_id: uuid.UUID | None,
    card_id: uuid.UUID | None,
) -> None:
    """Enriquece un movimiento creado por Gmail cuando llega el estado de cuenta PDF oficial."""
    if existing.import_id is None:
        existing.import_id = import_id
    if pdf_reference and not existing.reference_number:
        existing.reference_number = pdf_reference
    if account_id and existing.account_id is None and existing.card_id is None:
        existing.account_id = account_id
    if card_id and existing.card_id is None and existing.account_id is None:
        existing.card_id = card_id

    cleaned_pdf = pdf_description.strip()
    if cleaned_pdf and (
        existing.description.strip().lower() in GENERIC_EMAIL_DESCRIPTIONS
        or len(cleaned_pdf) > len(existing.description.strip())
    ):
        existing.description = cleaned_pdf[:255]
