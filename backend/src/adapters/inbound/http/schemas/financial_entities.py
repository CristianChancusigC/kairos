import uuid
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


# --- Banks ---
class BankCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    country_code: str = Field(default="EC", min_length=2, max_length=2)


class BankUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    country_code: str | None = Field(default=None, min_length=2, max_length=2)


class BankResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    name: str
    country_code: str


# --- Financial Accounts ---
AccountType = Literal["checking", "savings", "investment", "cash", "other"]


class AccountCreate(BaseModel):
    bank_id: uuid.UUID
    name: str = Field(..., min_length=1, max_length=120)
    account_type: AccountType
    masked_number: str = Field(..., min_length=2, max_length=20)
    purpose: str | None = Field(default=None, max_length=255)
    current_balance: Decimal = Field(default=Decimal("0.00"))
    balance_as_of_date: date | None = None


class AccountUpdate(BaseModel):
    bank_id: uuid.UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=120)
    account_type: AccountType | None = None
    masked_number: str | None = Field(default=None, min_length=2, max_length=20)
    purpose: str | None = Field(default=None, max_length=255)
    current_balance: Decimal | None = None
    balance_as_of_date: date | None = None
    is_active: bool | None = None


class AccountResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    bank_id: uuid.UUID
    name: str
    account_type: str
    masked_number: str
    purpose: str | None
    current_balance: Decimal
    balance_as_of_date: date | None = None
    is_active: bool


class AccountBalanceReconcileRequest(BaseModel):
    actual_balance: Decimal
    reason: Literal["interest", "transfer", "adjustment"] = "interest"
    counterpart_account_id: uuid.UUID | None = None
    reconcile_date: date | None = None
    notes: str | None = Field(default=None, max_length=255)


class AccountBalanceReconcileResponse(BaseModel):
    account: AccountResponse
    delta: Decimal
    transaction_id: uuid.UUID | None = None


# --- Payment Cards ---
CardType = Literal["credit", "debit"]


class CardCreate(BaseModel):
    bank_id: uuid.UUID
    linked_account_id: uuid.UUID | None = None
    name: str = Field(..., min_length=1, max_length=120)
    card_type: CardType
    masked_number: str = Field(..., min_length=2, max_length=20)
    credit_limit: Decimal | None = Field(default=None, ge=Decimal("0.00"))
    cutoff_day: int | None = Field(default=None, ge=1, le=31)
    payment_due_day: int | None = Field(default=None, ge=1, le=31)


class CardUpdate(BaseModel):
    linked_account_id: uuid.UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=120)
    card_type: CardType | None = None
    masked_number: str | None = Field(default=None, min_length=2, max_length=20)
    credit_limit: Decimal | None = Field(default=None, ge=Decimal("0.00"))
    cutoff_day: int | None = Field(default=None, ge=1, le=31)
    payment_due_day: int | None = Field(default=None, ge=1, le=31)


class CardResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    bank_id: uuid.UUID
    linked_account_id: uuid.UUID | None
    name: str
    card_type: str
    masked_number: str
    credit_limit: Decimal | None
    cutoff_day: int | None
    payment_due_day: int | None