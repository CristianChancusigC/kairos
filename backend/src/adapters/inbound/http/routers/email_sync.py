import logging
import uuid
from datetime import UTC, datetime
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.email_sync import (
    CURRENT_TERMS_VERSION,
    AcceptTermsRequest,
    EmailSyncConfigResponse,
    GoogleOAuthConnectRequest,
    SenderRule,
    SyncedTransactionItem,
    TriggerEmailSyncRequest,
    TriggerEmailSyncResponse,
    UpdateSendersRequest,
)
from src.adapters.outbound.ai.provider_adapter import get_ai_provider
from src.adapters.outbound.email.gmail_client import GmailApiError
from src.adapters.outbound.email.google_oauth import (
    GoogleOAuthConfigError,
    GoogleOAuthError,
    GoogleTokenExpiredError,
    exchange_auth_code,
    is_google_oauth_configured,
    revoke_token,
)
from src.adapters.outbound.email.sync_service import sync_user_gmail
from src.adapters.outbound.email.token_crypto import (
    TokenDecryptionError,
    TokenEncryptionConfigError,
    decrypt_token,
    encrypt_token,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.email_sync import EmailSyncConfigModel
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    PaymentCardModel,
    UserModel,
)
from src.ports.ai_provider import AIProviderPort

router = APIRouter(prefix="/email-sync", tags=["Email Sync"])
logger = logging.getLogger(__name__)


def _serialize_config(config: EmailSyncConfigModel | None) -> EmailSyncConfigResponse:
    if config is None:
        return EmailSyncConfigResponse(
            status="disconnected",
            google_email=None,
            terms_accepted=False,
            terms_version=None,
            terms_accepted_at=None,
            current_terms_version=CURRENT_TERMS_VERSION,
            sender_rules=[],
            connected_at=None,
            last_sync_at=None,
            last_error=None,
            has_refresh_token=False,
            google_configured=is_google_oauth_configured(),
        )

    parsed_rules: list[SenderRule] = []
    for raw in config.sender_rules or []:
        try:
            parsed_rules.append(SenderRule.model_validate(raw))
        except ValidationError as exc:
            logger.warning("Regla de remitente inválida omitida: %s", exc)

    raw_status = config.status if config.status in {"disconnected", "connected", "expired"} else "disconnected"
    return EmailSyncConfigResponse(
        status=raw_status,  # type: ignore[arg-type]
        google_email=config.google_email,
        terms_accepted=config.terms_accepted,
        terms_version=config.terms_version,
        terms_accepted_at=config.terms_accepted_at,
        current_terms_version=CURRENT_TERMS_VERSION,
        sender_rules=parsed_rules,
        connected_at=config.connected_at,
        last_sync_at=config.last_sync_at,
        last_error=config.last_error,
        has_refresh_token=bool(config.encrypted_refresh_token),
        google_configured=is_google_oauth_configured(),
    )


def _get_or_create_config(db: Session, user_id: uuid.UUID) -> EmailSyncConfigModel:
    config = db.scalar(
        select(EmailSyncConfigModel).where(EmailSyncConfigModel.user_id == user_id)
    )
    if config is None:
        config = EmailSyncConfigModel(user_id=user_id, sender_rules=[])
        db.add(config)
        db.flush()
    return config


@router.get("/config", response_model=EmailSyncConfigResponse)
def get_email_sync_config(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailSyncConfigResponse:
    config = db.scalar(
        select(EmailSyncConfigModel).where(
            EmailSyncConfigModel.user_id == current_user.id
        )
    )
    return _serialize_config(config)


@router.post("/accept-terms", response_model=EmailSyncConfigResponse)
def accept_email_sync_terms(
    payload: AcceptTermsRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailSyncConfigResponse:
    if payload.terms_version != CURRENT_TERMS_VERSION:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Versión de términos inválida. Se requiere '{CURRENT_TERMS_VERSION}'.",
        )

    config = _get_or_create_config(db, current_user.id)
    config.terms_accepted = True
    config.terms_version = CURRENT_TERMS_VERSION
    config.terms_accepted_at = datetime.now(UTC)
    db.commit()
    db.refresh(config)
    return _serialize_config(config)


@router.put("/senders", response_model=EmailSyncConfigResponse)
def update_email_sync_senders(
    payload: UpdateSendersRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailSyncConfigResponse:
    # Deduplicar por correo conservando el último valor ingresado
    deduped: dict[str, SenderRule] = {}
    for rule in payload.sender_rules:
        deduped[rule.email] = rule
    unique_rules = list(deduped.values())

    # Verificar pertenencia de cuentas y tarjetas referenciadas
    account_ids = {r.account_id for r in unique_rules if r.account_id is not None}
    if account_ids:
        owned_accounts = set(
            db.scalars(
                select(FinancialAccountModel.id).where(
                    FinancialAccountModel.user_id == current_user.id,
                    FinancialAccountModel.id.in_(account_ids),
                )
            ).all()
        )
        if owned_accounts != account_ids:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Una o más cuentas asignadas a los remitentes no existen.",
            )

    card_ids = {r.card_id for r in unique_rules if r.card_id is not None}
    if card_ids:
        owned_cards = set(
            db.scalars(
                select(PaymentCardModel.id).where(
                    PaymentCardModel.user_id == current_user.id,
                    PaymentCardModel.id.in_(card_ids),
                )
            ).all()
        )
        if owned_cards != card_ids:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Una o más tarjetas asignadas a los remitentes no existen.",
            )

    config = _get_or_create_config(db, current_user.id)
    config.sender_rules = [
        {
            "email": r.email,
            "label": r.label,
            "account_id": str(r.account_id) if r.account_id else None,
            "card_id": str(r.card_id) if r.card_id else None,
        }
        for r in unique_rules
    ]
    db.commit()
    db.refresh(config)
    return _serialize_config(config)


@router.post("/oauth/connect", response_model=EmailSyncConfigResponse)
def connect_google_gmail(
    payload: GoogleOAuthConnectRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailSyncConfigResponse:
    config = _get_or_create_config(db, current_user.id)
    if not config.terms_accepted or config.terms_version != CURRENT_TERMS_VERSION:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Debes aceptar las condiciones de privacidad antes de conectar Gmail.",
        )

    try:
        result = exchange_auth_code(payload.code)
    except GoogleOAuthConfigError as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except GoogleOAuthError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    if result.refresh_token:
        try:
            config.encrypted_refresh_token = encrypt_token(result.refresh_token)
        except TokenEncryptionConfigError as exc:
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail=str(exc),
            ) from exc
    elif not config.encrypted_refresh_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Google no devolvió un refresh_token. Intenta autorizar nuevamente "
                "confirmando los permisos en la ventana de Google."
            ),
        )

    if result.google_email:
        config.google_email = result.google_email
    config.status = "connected"
    config.connected_at = datetime.now(UTC)
    config.last_error = None
    db.commit()
    db.refresh(config)
    return _serialize_config(config)


@router.post("/disconnect", response_model=EmailSyncConfigResponse)
def disconnect_google_gmail(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> EmailSyncConfigResponse:
    config = db.scalar(
        select(EmailSyncConfigModel).where(
            EmailSyncConfigModel.user_id == current_user.id
        )
    )
    if config is None:
        return _serialize_config(None)

    if config.encrypted_refresh_token:
        try:
            plain_token = decrypt_token(config.encrypted_refresh_token)
            revoke_token(plain_token)
        except (TokenEncryptionConfigError, TokenDecryptionError):
            pass

    config.encrypted_refresh_token = None
    config.google_email = None
    config.status = "disconnected"
    config.connected_at = None
    config.last_error = None
    db.commit()
    db.refresh(config)
    return _serialize_config(config)


@router.post("/sync", response_model=TriggerEmailSyncResponse)
def trigger_email_sync(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
    payload: TriggerEmailSyncRequest | None = None,
) -> TriggerEmailSyncResponse:
    config = db.scalar(
        select(EmailSyncConfigModel).where(
            EmailSyncConfigModel.user_id == current_user.id
        )
    )
    if config is None or config.status == "disconnected" or not config.encrypted_refresh_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Primero conecta tu cuenta de Gmail antes de buscar movimientos.",
        )

    try:
        summary = sync_user_gmail(
            db,
            config,
            ai_provider,
            lookback_days=payload.lookback_days if payload else None,
            sender_emails=payload.sender_emails if payload else None,
            balance_impact_mode=payload.balance_impact_mode if payload else "auto",
            force_rescan=payload.force_rescan if payload else False,
        )
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc
    except GoogleTokenExpiredError as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=str(exc),
        ) from exc
    except (TokenDecryptionError, TokenEncryptionConfigError, GoogleOAuthConfigError) as exc:
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail=str(exc),
        ) from exc
    except (GmailApiError, GoogleOAuthError) as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=str(exc),
        ) from exc

    return TriggerEmailSyncResponse(
        checked=summary.checked,
        already_processed=summary.already_processed,
        imported=summary.imported,
        internal_transfers=summary.internal_transfers,
        duplicates=summary.duplicates,
        ignored=summary.ignored,
        errors=summary.errors,
        status=summary.status,  # type: ignore[arg-type]
        last_sync_at=summary.last_sync_at,
        items=[
            SyncedTransactionItem(
                status=it.status,
                transaction_date=it.transaction_date,
                description=it.description,
                subject=it.subject,
                amount=it.amount,
                transaction_type=it.transaction_type,
                method=it.method,
                target_name=it.target_name,
                reason=it.reason,
            )
            for it in summary.items
        ],
    )
