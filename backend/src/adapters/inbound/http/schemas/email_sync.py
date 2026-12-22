import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from src.adapters.outbound.persistence.balance import BalanceImpactMode

CURRENT_TERMS_VERSION = "v1.0"
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")

EmailSyncStatus = Literal["disconnected", "connected", "expired"]


class SenderRule(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    label: str | None = Field(default=None, max_length=80)
    account_id: uuid.UUID | None = None
    card_id: uuid.UUID | None = None

    @field_validator("email")
    @classmethod
    def validate_email(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if not EMAIL_RE.match(cleaned):
            raise ValueError(f"Correo de remitente inválido: '{value}'")
        return cleaned

    @field_validator("label")
    @classmethod
    def clean_label(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @model_validator(mode="after")
    def validate_single_target(self) -> "SenderRule":
        if self.account_id and self.card_id:
            raise ValueError(
                "Cada remitente solo puede asociarse a una cuenta O a una tarjeta, no a ambas."
            )
        return self


class AcceptTermsRequest(BaseModel):
    terms_version: str = Field(default=CURRENT_TERMS_VERSION, min_length=1, max_length=20)


class UpdateSendersRequest(BaseModel):
    sender_rules: list[SenderRule] = Field(default_factory=list, max_length=30)


class GoogleOAuthConnectRequest(BaseModel):
    code: str = Field(..., min_length=4, max_length=2048)


class EmailSyncConfigResponse(BaseModel):
    status: EmailSyncStatus
    google_email: str | None
    terms_accepted: bool
    terms_version: str | None
    terms_accepted_at: datetime | None
    current_terms_version: str
    sender_rules: list[SenderRule]
    connected_at: datetime | None
    last_sync_at: datetime | None
    last_error: str | None
    has_refresh_token: bool
    google_configured: bool


class TriggerEmailSyncRequest(BaseModel):
    lookback_days: int | None = Field(default=None, ge=1, le=30)
    sender_emails: list[str] | None = Field(default=None, max_length=30)
    balance_impact_mode: BalanceImpactMode = "auto"
    force_rescan: bool = False


SyncItemStatus = Literal[
    "imported", "internal_transfer", "duplicate", "ignored", "error"
]


class SyncedTransactionItem(BaseModel):
    status: SyncItemStatus
    transaction_date: str
    description: str
    subject: str | None = None
    amount: Decimal | None = None
    transaction_type: str | None = None
    method: str
    target_name: str | None = None
    reason: str | None = None


class TriggerEmailSyncResponse(BaseModel):
    checked: int
    already_processed: int = 0
    imported: int
    internal_transfers: int = 0
    duplicates: int
    ignored: int
    errors: int
    status: EmailSyncStatus
    last_sync_at: datetime | None
    items: list[SyncedTransactionItem]
