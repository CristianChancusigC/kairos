import logging
import re
import uuid
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Literal

from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.routers.transactions import _build_fingerprint
from src.adapters.outbound.email.email_parser import (
    ParsedEmailTransaction,
    parse_email_transaction,
)
from src.adapters.outbound.email.gmail_client import (
    GmailApiError,
    fetch_message,
    list_message_ids,
)
from src.adapters.outbound.email.google_oauth import (
    GoogleOAuthError,
    GoogleTokenExpiredError,
    refresh_access_token,
)
from src.adapters.outbound.email.token_crypto import decrypt_token
from src.adapters.outbound.persistence.balance import (
    BalanceImpactMode,
    should_affect_balance,
)
from src.adapters.outbound.persistence.models.email_sync import (
    EmailSyncConfigModel,
    ProcessedEmailMessageModel,
)
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    PaymentCardModel,
)
from src.adapters.outbound.persistence.models.transactions import (
    TransactionModel,
    TransferGroupModel,
)
from src.adapters.outbound.persistence.reconciliation import (
    find_fuzzy_duplicate_transaction,
)
from src.domain.enums import TransactionType
from src.ports.ai_provider import AIProviderPort

logger = logging.getLogger(__name__)

SyncItemStatus = Literal[
    "imported", "internal_transfer", "duplicate", "ignored", "error"
]


@dataclass
class SyncedTransactionPreview:
    status: SyncItemStatus
    transaction_date: str
    description: str
    subject: str | None = None
    amount: Decimal | None = None
    transaction_type: str | None = None
    method: str = "regex"
    target_name: str | None = None
    reason: str | None = None


@dataclass
class EmailSyncSummary:
    checked: int = 0
    already_processed: int = 0
    imported: int = 0
    internal_transfers: int = 0
    duplicates: int = 0
    ignored: int = 0
    errors: int = 0
    status: str = "connected"
    last_sync_at: datetime | None = None
    items: list[SyncedTransactionPreview] = field(default_factory=list)


def _extract_digits(masked: str) -> str:
    return re.sub(r"\D", "", masked or "")


def _find_account_by_last4(
    last4: str | None, accounts: list[FinancialAccountModel]
) -> FinancialAccountModel | None:
    if not last4:
        return None
    matches = [a for a in accounts if _extract_digits(a.masked_number).endswith(last4)]
    return matches[0] if matches else None


def _find_flexible_account(
    accounts: list[FinancialAccountModel],
    *,
    bank_id: uuid.UUID | None,
    exclude_id: uuid.UUID | None = None,
) -> FinancialAccountModel | None:
    """Busca una cuenta de ahorro flexible / programado del mismo banco (o de respaldo)."""
    hints = ("flexi", "ahorro programado", "flexible", "ahorrar")
    candidates = [a for a in accounts if a.id != exclude_id]
    same_bank = [a for a in candidates if bank_id is not None and a.bank_id == bank_id]
    for pool in (same_bank, candidates):
        for acc in pool:
            name_l = acc.name.lower()
            if any(h in name_l for h in hints):
                return acc
        for acc in pool:
            if acc.account_type == "investment":
                return acc
    return None


def _resolve_target(
    parsed: ParsedEmailTransaction,
    sender_rule: dict | None,
    accounts: list[FinancialAccountModel],
    cards: list[PaymentCardModel],
) -> tuple[FinancialAccountModel | None, PaymentCardModel | None]:
    """Asocia el movimiento por últimos dígitos del correo y, si no hay coincidencia, por la regla del remitente."""
    if parsed.last4:
        matching_cards = [
            c for c in cards if _extract_digits(c.masked_number).endswith(parsed.last4)
        ]
        matching_accounts = [
            a
            for a in accounts
            if _extract_digits(a.masked_number).endswith(parsed.last4)
        ]
        if parsed.is_card and matching_cards:
            return None, matching_cards[0]
        if not parsed.is_card and matching_accounts:
            return matching_accounts[0], None
        if matching_cards:
            return None, matching_cards[0]
        if matching_accounts:
            return matching_accounts[0], None

    if sender_rule:
        acc_id = sender_rule.get("account_id")
        if acc_id:
            acc = next((a for a in accounts if str(a.id) == str(acc_id)), None)
            if acc:
                return acc, None
        card_id = sender_rule.get("card_id")
        if card_id:
            card = next((c for c in cards if str(c.id) == str(card_id)), None)
            if card:
                return None, card

    return None, None


def sync_user_gmail(
    db: Session,
    config: EmailSyncConfigModel,
    ai_provider: AIProviderPort | None,
    *,
    lookback_days: int | None = None,
    sender_emails: list[str] | None = None,
    balance_impact_mode: BalanceImpactMode = "auto",
    force_rescan: bool = False,
    max_messages: int = 100,
) -> EmailSyncSummary:
    if config.status == "disconnected" or not config.encrypted_refresh_token:
        raise ValueError("Gmail no está conectado para este usuario.")

    rules_by_email: dict[str, dict] = {}
    for raw in config.sender_rules or []:
        email = str(raw.get("email") or "").strip().lower()
        if email:
            rules_by_email[email] = raw

    if sender_emails is not None:
        requested = {s.strip().lower() for s in sender_emails if s and s.strip()}
        senders = [email for email in rules_by_email if email in requested]
        if not senders:
            raise ValueError(
                "Selecciona al menos un remitente configurado para buscar movimientos."
            )
    else:
        senders = list(rules_by_email.keys())
        if not senders:
            raise ValueError(
                "Configura al menos un remitente bancario antes de buscar movimientos."
            )

    plain_refresh = decrypt_token(config.encrypted_refresh_token)

    try:
        access_token = refresh_access_token(plain_refresh)
    except GoogleTokenExpiredError as exc:
        config.status = "expired"
        config.last_error = str(exc)[:500]
        db.commit()
        raise

    now_utc = datetime.now(UTC)
    if lookback_days is not None:
        clamped_days = max(1, min(lookback_days, 30))
        after_dt = now_utc - timedelta(days=clamped_days)
    elif config.last_sync_at is not None:
        after_dt = config.last_sync_at - timedelta(days=1)
    else:
        after_dt = now_utc - timedelta(days=7)

    message_ids = list_message_ids(
        access_token=access_token,
        senders=senders,
        after_dt=after_dt,
        max_results=max_messages,
    )

    summary = EmailSyncSummary(status="connected")
    if not message_ids:
        config.last_sync_at = now_utc
        config.last_error = None
        db.commit()
        summary.last_sync_at = now_utc
        return summary

    existing_processed_rows = list(
        db.scalars(
            select(ProcessedEmailMessageModel).where(
                ProcessedEmailMessageModel.user_id == config.user_id,
                ProcessedEmailMessageModel.gmail_message_id.in_(message_ids),
            )
        ).all()
    )
    processed_by_mid = {row.gmail_message_id: row for row in existing_processed_rows}

    # Si un movimiento importado fue eliminado anteriormente (transaction_id quedó en NULL),
    # liberamos el correo automáticamente para volver a evaluarlo.
    orphaned_mids: set[str] = set()
    for mid, row in list(processed_by_mid.items()):
        if row.status == "imported" and row.transaction_id is None:
            orphaned_mids.add(mid)
            db.delete(row)
            del processed_by_mid[mid]
    if orphaned_mids:
        db.flush()

    if force_rescan:
        pending_ids = list(message_ids)
        summary.already_processed = 0
    else:
        pending_ids = [mid for mid in message_ids if mid not in processed_by_mid]
        summary.already_processed = len(message_ids) - len(pending_ids)

    def _record_processed(
        mid: str,
        *,
        sender_email: str | None,
        status: str,
        transaction_id: uuid.UUID | None = None,
    ) -> None:
        existing_row = processed_by_mid.get(mid)
        if existing_row is not None:
            existing_row.sender_email = sender_email
            existing_row.status = status
            existing_row.transaction_id = transaction_id
            existing_row.processed_at = now_utc
        else:
            new_row = ProcessedEmailMessageModel(
                user_id=config.user_id,
                gmail_message_id=mid,
                sender_email=sender_email,
                status=status,
                transaction_id=transaction_id,
            )
            db.add(new_row)
            processed_by_mid[mid] = new_row

    summary.checked = len(pending_ids)
    if not pending_ids:
        config.last_sync_at = now_utc
        config.last_error = None
        db.commit()
        summary.last_sync_at = now_utc
        return summary

    accounts = list(
        db.scalars(
            select(FinancialAccountModel).where(
                FinancialAccountModel.user_id == config.user_id,
                FinancialAccountModel.is_active.is_(True),
            )
        ).all()
    )
    cards = list(
        db.scalars(
            select(PaymentCardModel).where(PaymentCardModel.user_id == config.user_id)
        ).all()
    )
    existing_fingerprints = set(
        db.scalars(
            select(TransactionModel.fingerprint_hash).where(
                TransactionModel.user_id == config.user_id
            )
        ).all()
    )

    matched_tx_ids: set[uuid.UUID] = set()
    account_hints = [f"{a.name} ({a.masked_number})" for a in accounts]

    for message_id in pending_ids:
        try:
            msg = fetch_message(access_token, message_id)
            outcome = parse_email_transaction(
                subject=msg.subject,
                body=msg.body_text,
                fallback_date=msg.received_date,
                ai_provider=ai_provider,
                account_hints=account_hints,
            )

            if outcome.status == "ignored" or outcome.transaction is None:
                _record_processed(
                    message_id,
                    sender_email=msg.sender_email or None,
                    status="ignored",
                )
                summary.ignored += 1
                summary.items.append(
                    SyncedTransactionPreview(
                        status="ignored",
                        transaction_date=msg.received_date.isoformat(),
                        description=msg.subject or "(Sin asunto)",
                        subject=msg.subject or None,
                        method="ignored",
                        reason=outcome.reason or "Correo no transaccional omitido.",
                    )
                )
                continue

            parsed = outcome.transaction
            rule = rules_by_email.get(msg.sender_email)
            account, card = _resolve_target(parsed, rule, accounts, cards)

            # Detección automática de transferencia interna entre cuentas propias:
            # 1) Retiro/aporte de FlexiAhorro o Ahorro Programado
            # 2) Transferencia explícita Cuenta A -> Cuenta B por últimos dígitos
            origin_account = account
            dest_account: FinancialAccountModel | None = None
            if parsed.flexible_transfer == "from_flexible" and account is not None:
                flex_acc = _find_flexible_account(
                    accounts, bank_id=account.bank_id, exclude_id=account.id
                )
                if flex_acc is not None:
                    origin_account = flex_acc
                    dest_account = account
            elif parsed.flexible_transfer == "to_flexible" and account is not None:
                flex_acc = _find_flexible_account(
                    accounts, bank_id=account.bank_id, exclude_id=account.id
                )
                if flex_acc is not None:
                    origin_account = account
                    dest_account = flex_acc
            elif account is not None and parsed.transaction_type == TransactionType.EXPENSE:
                dest_account = _find_account_by_last4(parsed.destination_last4, accounts)

            is_internal_transfer = (
                origin_account is not None
                and dest_account is not None
                and dest_account.id != origin_account.id
            )

            if is_internal_transfer and origin_account is not None and dest_account is not None:
                account = origin_account
                fp_out = _build_fingerprint(
                    user_id=config.user_id,
                    target_id=account.id,
                    tx_date=parsed.transaction_date,
                    amount=parsed.amount,
                    tx_type=TransactionType.TRANSFER_OUT,
                    description=parsed.description,
                    reference_number=parsed.reference_number,
                )
                fp_in = _build_fingerprint(
                    user_id=config.user_id,
                    target_id=dest_account.id,
                    tx_date=parsed.transaction_date,
                    amount=parsed.amount,
                    tx_type=TransactionType.TRANSFER_IN,
                    description=parsed.description,
                    reference_number=parsed.reference_number,
                )
                fuzzy_transfer = find_fuzzy_duplicate_transaction(
                    db,
                    user_id=config.user_id,
                    amount=parsed.amount,
                    transaction_date=parsed.transaction_date,
                    transaction_type=TransactionType.TRANSFER_OUT.value,
                    allowed_types=[
                        TransactionType.TRANSFER_OUT.value,
                        TransactionType.EXPENSE.value,
                    ],
                    account_id=account.id,
                    reference_number=parsed.reference_number,
                    exclude_ids=matched_tx_ids,
                )

                if (
                    fp_out in existing_fingerprints
                    or fp_in in existing_fingerprints
                    or fuzzy_transfer is not None
                ):
                    if fuzzy_transfer is not None:
                        matched_tx_ids.add(fuzzy_transfer.id)
                    _record_processed(
                        message_id,
                        sender_email=msg.sender_email or None,
                        status="duplicate",
                        transaction_id=fuzzy_transfer.id if fuzzy_transfer else None,
                    )
                    summary.duplicates += 1
                    summary.items.append(
                        SyncedTransactionPreview(
                            status="duplicate",
                            transaction_date=parsed.transaction_date.isoformat(),
                            description=parsed.description,
                            subject=msg.subject or None,
                            amount=parsed.amount,
                            transaction_type=TransactionType.TRANSFER_OUT.value,
                            method=outcome.method,
                            target_name=f"{account.name} → {dest_account.name}",
                            reason=(
                                f"Coincide con movimiento ya registrado ({fuzzy_transfer.transaction_date}: "
                                f"{fuzzy_transfer.description})"
                                if fuzzy_transfer is not None
                                else "Ya existía un registro con la misma huella."
                            ),
                        )
                    )
                    continue

                group = TransferGroupModel(
                    user_id=config.user_id,
                    group_type="internal_transfer",
                    notes=parsed.description[:255],
                )
                db.add(group)
                db.flush()

                affects_out = should_affect_balance(
                    mode=balance_impact_mode,
                    tx_date=parsed.transaction_date,
                    balance_as_of_date=getattr(account, "balance_as_of_date", None),
                )
                affects_in = should_affect_balance(
                    mode=balance_impact_mode,
                    tx_date=parsed.transaction_date,
                    balance_as_of_date=getattr(dest_account, "balance_as_of_date", None),
                )
                tx_out = TransactionModel(
                    user_id=config.user_id,
                    account_id=account.id,
                    transfer_group_id=group.id,
                    transaction_date=parsed.transaction_date,
                    reference_number=parsed.reference_number,
                    description=parsed.description,
                    amount=parsed.amount,
                    currency="USD",
                    transaction_type=TransactionType.TRANSFER_OUT,
                    source="gmail",
                    affects_balance=affects_out,
                    fingerprint_hash=fp_out,
                )
                tx_in = TransactionModel(
                    user_id=config.user_id,
                    account_id=dest_account.id,
                    transfer_group_id=group.id,
                    transaction_date=parsed.transaction_date,
                    reference_number=parsed.reference_number,
                    description=parsed.description,
                    amount=parsed.amount,
                    currency="USD",
                    transaction_type=TransactionType.TRANSFER_IN,
                    source="gmail",
                    affects_balance=affects_in,
                    fingerprint_hash=fp_in,
                )
                db.add(tx_out)
                db.add(tx_in)
                db.flush()

                existing_fingerprints.add(fp_out)
                existing_fingerprints.add(fp_in)
                if affects_out:
                    account.current_balance -= parsed.amount
                if affects_in:
                    dest_account.current_balance += parsed.amount

                _record_processed(
                    message_id,
                    sender_email=msg.sender_email or None,
                    status="imported",
                    transaction_id=tx_out.id,
                )
                matched_tx_ids.add(tx_out.id)
                matched_tx_ids.add(tx_in.id)
                summary.imported += 1
                summary.internal_transfers += 1
                transfer_note = (
                    "Transferencia entre tus propias cuentas (no se cuenta como gasto)."
                    if (affects_out or affects_in)
                    else "Transferencia entre tus cuentas (solo historial, sin modificar saldos)."
                )
                summary.items.append(
                    SyncedTransactionPreview(
                        status="internal_transfer",
                        transaction_date=parsed.transaction_date.isoformat(),
                        description=parsed.description,
                        subject=msg.subject or None,
                        amount=parsed.amount,
                        transaction_type=TransactionType.TRANSFER_OUT.value,
                        method=outcome.method,
                        target_name=f"{account.name} → {dest_account.name}",
                        reason=transfer_note,
                    )
                )
                continue

            # Movimiento normal (gasto, ingreso o pago de tarjeta desde cuenta)
            effective_tx_type = (
                TransactionType.CARD_PAYMENT.value
                if (parsed.is_card_payment and account is not None and card is None)
                else parsed.transaction_type
            )
            account_id = account.id if account else None
            card_id = card.id if card else None
            target_id = account_id or card_id or config.user_id
            target_name = account.name if account else (card.name if card else None)

            fp = _build_fingerprint(
                user_id=config.user_id,
                target_id=target_id,
                tx_date=parsed.transaction_date,
                amount=parsed.amount,
                tx_type=effective_tx_type,
                description=parsed.description,
                reference_number=parsed.reference_number,
            )

            matching_types = (
                [
                    TransactionType.EXPENSE.value,
                    TransactionType.TRANSFER_OUT.value,
                    TransactionType.CARD_PAYMENT.value,
                ]
                if effective_tx_type in (TransactionType.EXPENSE.value, TransactionType.CARD_PAYMENT.value)
                else [TransactionType.INCOME.value, TransactionType.TRANSFER_IN.value]
            )
            fuzzy_match = find_fuzzy_duplicate_transaction(
                db,
                user_id=config.user_id,
                amount=parsed.amount,
                transaction_date=parsed.transaction_date,
                transaction_type=effective_tx_type,
                allowed_types=matching_types,
                account_id=account_id,
                card_id=card_id,
                reference_number=parsed.reference_number,
                exclude_ids=matched_tx_ids,
            )

            if fp in existing_fingerprints or fuzzy_match is not None:
                if fuzzy_match is not None:
                    matched_tx_ids.add(fuzzy_match.id)
                _record_processed(
                    message_id,
                    sender_email=msg.sender_email or None,
                    status="duplicate",
                    transaction_id=fuzzy_match.id if fuzzy_match else None,
                )
                summary.duplicates += 1
                summary.items.append(
                    SyncedTransactionPreview(
                        status="duplicate",
                        transaction_date=parsed.transaction_date.isoformat(),
                        description=parsed.description,
                        subject=msg.subject or None,
                        amount=parsed.amount,
                        transaction_type=parsed.transaction_type,
                        method=outcome.method,
                        target_name=target_name,
                        reason=(
                            f"Coincide con movimiento ya registrado ({fuzzy_match.transaction_date}: "
                            f"{fuzzy_match.description})"
                            if fuzzy_match is not None
                            else "Ya existía un movimiento idéntico registrado."
                        ),
                    )
                )
                continue

            existing_fingerprints.add(fp)
            affects = (
                should_affect_balance(
                    mode=balance_impact_mode,
                    tx_date=parsed.transaction_date,
                    balance_as_of_date=getattr(account, "balance_as_of_date", None),
                )
                if account is not None
                else False
            )
            tx = TransactionModel(
                user_id=config.user_id,
                account_id=account_id,
                card_id=card_id,
                transaction_date=parsed.transaction_date,
                reference_number=parsed.reference_number,
                description=parsed.description,
                amount=parsed.amount,
                currency="USD",
                transaction_type=effective_tx_type,
                source="gmail",
                affects_balance=affects,
                fingerprint_hash=fp,
            )
            db.add(tx)
            db.flush()

            if account is not None and affects:
                if effective_tx_type == TransactionType.INCOME.value:
                    account.current_balance += parsed.amount
                else:
                    account.current_balance -= parsed.amount

            _record_processed(
                message_id,
                sender_email=msg.sender_email or None,
                status="imported",
                transaction_id=tx.id,
            )
            matched_tx_ids.add(tx.id)
            summary.imported += 1
            if account is not None and not affects:
                saved_reason = (
                    f"Guardado en {target_name} (solo historial, sin modificar saldo)."
                )
            elif target_name:
                saved_reason = f"Guardado en {target_name}."
            else:
                saved_reason = "Guardado sin cuenta/tarjeta asignada."
            summary.items.append(
                SyncedTransactionPreview(
                    status="imported",
                    transaction_date=parsed.transaction_date.isoformat(),
                    description=parsed.description,
                    subject=msg.subject or None,
                    amount=parsed.amount,
                    transaction_type=parsed.transaction_type,
                    method=outcome.method,
                    target_name=target_name,
                    reason=saved_reason,
                )
            )
        except (GmailApiError, GoogleOAuthError) as exc:
            logger.warning("Error de Gmail al procesar %s: %s", message_id, exc)
            summary.errors += 1
            summary.items.append(
                SyncedTransactionPreview(
                    status="error",
                    transaction_date=now_utc.date().isoformat(),
                    description=f"Mensaje {message_id[:10]}...",
                    method="error",
                    reason=str(exc),
                )
            )
        except Exception:
            logger.exception("Error inesperado al procesar correo %s", message_id)
            summary.errors += 1
            summary.items.append(
                SyncedTransactionPreview(
                    status="error",
                    transaction_date=now_utc.date().isoformat(),
                    description=f"Mensaje {message_id[:10]}...",
                    method="error",
                    reason="Error inesperado al leer o procesar el correo.",
                )
            )

    config.status = "connected"
    config.last_sync_at = now_utc
    config.last_error = (
        f"{summary.errors} correo(s) no pudieron procesarse en la última sincronización."
        if summary.errors > 0
        else None
    )
    db.commit()
    summary.last_sync_at = now_utc
    return summary
