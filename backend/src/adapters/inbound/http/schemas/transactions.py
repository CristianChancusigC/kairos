import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

TransactionType = Literal["income", "expense", "transfer"]


# --- Categories ---
class CategoryCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=100)
    parent_id: uuid.UUID | None = None
    icon: str | None = Field(default=None, max_length=50)


class CategoryUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=100)
    icon: str | None = Field(default=None, max_length=50)


class CategoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    user_id: uuid.UUID | None
    parent_id: uuid.UUID | None
    name: str
    icon: str | None


# --- Transactions ---
class TransactionCreate(BaseModel):
    account_id: uuid.UUID | None = None
    card_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    transaction_date: date
    reference_number: str | None = Field(default=None, max_length=64)
    description: str = Field(..., min_length=1, max_length=255)
    amount: Decimal = Field(..., gt=Decimal("0.00"))
    currency: str = Field(default="USD", min_length=3, max_length=3)
    transaction_type: Literal["income", "expense", "card_payment"]
    affects_balance: bool = True
    notes: str | None = None

    @model_validator(mode="after")
    def validate_account_or_card(self) -> "TransactionCreate":
        if not self.account_id and not self.card_id:
            raise ValueError("Debes indicar account_id o card_id")
        return self


class TransactionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    account_id: uuid.UUID | None
    card_id: uuid.UUID | None
    category_id: uuid.UUID | None
    transfer_group_id: uuid.UUID | None
    transaction_date: date
    reference_number: str | None
    description: str
    amount: Decimal
    currency: str
    transaction_type: str
    source: str
    affects_balance: bool = True
    needs_review: bool = False
    fingerprint_hash: str
    notes: str | None
    created_at: datetime


class TransactionCategoryUpdate(BaseModel):
    category_id: uuid.UUID | None = None


class TransactionBulkDelete(BaseModel):
    ids: list[uuid.UUID] = Field(..., min_length=1, max_length=500)


class TransactionBulkDeleteResponse(BaseModel):
    deleted: int


class TransactionReclassifyRequest(BaseModel):
    target_type: Literal["expense", "income", "card_payment", "transfer"]
    counterpart_account_id: uuid.UUID | None = None
    description: str | None = Field(default=None, max_length=255)
    notes: str | None = Field(default=None, max_length=500)
    update_counterpart_balance: bool = True

# --- Internal Transfers ---
class TransferCreate(BaseModel):
    from_account_id: uuid.UUID
    to_account_id: uuid.UUID
    amount: Decimal = Field(..., gt=Decimal("0.00"))
    transaction_date: date
    description: str = Field(default="Transferencia interna", max_length=255)
    notes: str | None = Field(default=None, max_length=255)

    @model_validator(mode="after")
    def validate_distinct_accounts(self) -> "TransferCreate":
        if self.from_account_id == self.to_account_id:
            raise ValueError("La cuenta de origen y destino deben ser distintas")
        return self


class TransferResponse(BaseModel):
    transfer_group_id: uuid.UUID
    outgoing: TransactionResponse
    incoming: TransactionResponse