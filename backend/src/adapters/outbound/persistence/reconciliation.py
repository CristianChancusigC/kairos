import re
import uuid
from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.outbound.persistence.models.transactions import TransactionModel

GENERIC_EMAIL_DESCRIPTIONS = frozenset(
    {"transferencia bancaria", "consumo con tarjeta"}
)

GENERIC_PDF_GLOSSES = frozenset(
    {
        "transferencia internet",
        "transferencia local",
        "transferencia interbancaria enviada",
        "transferencia interbancaria recibida",
        "cobro interbancario recibido",
        "transferencia bancaria",
        "consumo con tarjeta",
        "debito automatico",
        "nota de debito",
        "nota de credito",
        "retiro",
        "deposito",
    }
)


def normalize_gloss(text: str) -> str:
    cleaned = re.sub(r"\s+", " ", (text or "").strip().lower())
    return (
        cleaned.replace("á", "a")
        .replace("é", "e")
        .replace("í", "i")
        .replace("ó", "o")
        .replace("ú", "u")
    )


def is_generic_gloss(description: str) -> bool:
    norm = normalize_gloss(description)
    if not norm:
        return True
    if norm in GENERIC_PDF_GLOSSES or norm in GENERIC_EMAIL_DESCRIPTIONS:
        return True
    return any(
        norm.startswith(prefix)
        for prefix in (
            "transferencia internet",
            "transferencia interbancaria",
            "transferencia local",
        )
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

    ref_clean = reference_number.strip() if reference_number else None
    excluded = exclude_ids or set()
    filtered: list[TransactionModel] = []
    for tx in candidates:
        if tx.id in excluded:
            continue
        # Si ambos tienen referencia distinta y no vacía, son movimientos diferentes (ej. 2 compras iguales mismo día).
        if (
            ref_clean
            and tx.reference_number
            and tx.reference_number.strip() != ref_clean
        ):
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
        # Si el candidato no tiene cuenta ni tarjeta asignada, exigir fecha más estricta (±1 día)
        # salvo que coincida exactamente el número de referencia.
        is_unassigned = tx.account_id is None and tx.card_id is None
        if (
            is_unassigned
            and not (ref_clean and tx.reference_number == ref_clean)
            and abs((tx.transaction_date - transaction_date).days) > 1
        ):
            continue
        filtered.append(tx)

    if not filtered:
        return None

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
) -> bool:
    """
    Enriquece un movimiento creado por Gmail cuando llega el estado de cuenta PDF oficial.
    Devuelve True si el movimiento estaba sin cuenta asignada y se acaba de vincular a `account_id`.
    """
    was_unassigned_account = False
    if existing.import_id is None:
        existing.import_id = import_id
    if pdf_reference and not existing.reference_number:
        existing.reference_number = pdf_reference
    if account_id and existing.account_id is None and existing.card_id is None:
        existing.account_id = account_id
        was_unassigned_account = True
    if card_id and existing.card_id is None and existing.account_id is None:
        existing.card_id = card_id

    cleaned_pdf = pdf_description.strip()
    existing_clean = existing.description.strip()
    if cleaned_pdf:
        existing_is_generic = is_generic_gloss(existing_clean)
        pdf_is_generic = is_generic_gloss(cleaned_pdf)

        # Nunca sobrescribir una descripción específica del correo (ej. "Huevos")
        # con una glosa genérica del PDF (ej. "TRANSFERENCIA INTERNET").
        if (existing_is_generic and not pdf_is_generic) or (
            not existing_is_generic
            and not pdf_is_generic
            and len(cleaned_pdf) > len(existing_clean)
        ):
            existing.description = cleaned_pdf[:255]
        elif pdf_is_generic and not existing_is_generic:
            note_tag = f"PDF: {cleaned_pdf[:120]}"
            if not existing.notes:
                existing.notes = note_tag
            elif note_tag not in existing.notes:
                existing.notes = f"{existing.notes} | {note_tag}"[:500]

    return was_unassigned_account
