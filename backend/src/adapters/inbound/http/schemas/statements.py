import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from src.adapters.outbound.persistence.balance import BalanceImpactMode

StatementTxType = Literal[
    "income", "expense", "transfer_out", "transfer_in", "card_payment"
]


class StatementTransactionItem(BaseModel):
    transaction_date: date
    description: str = Field(..., min_length=1, max_length=255)
    amount: Decimal = Field(..., gt=Decimal("0.00"))
    transaction_type: StatementTxType
    reference_number: str | None = Field(default=None, max_length=64)
    installment_current: int | None = None
    installment_total: int | None = None
    counterpart_account_id: uuid.UUID | None = None
    needs_review: bool = False


class StatementImportCreate(BaseModel):
    account_id: uuid.UUID | None = None
    card_id: uuid.UUID | None = None
    file_hash: str = Field(..., min_length=64, max_length=64)
    statement_period: str = Field(..., min_length=4, max_length=20)
    period_start: date | None = None
    period_end: date | None = None
    opening_balance: Decimal | None = None
    closing_balance: Decimal | None = None
    minimum_payment: Decimal | None = None
    payment_due_date: date | None = None
    balance_impact_mode: BalanceImpactMode = "auto"
    transactions: list[StatementTransactionItem] = Field(..., min_length=1)

    @model_validator(mode="after")
    def validate_target(self) -> "StatementImportCreate":
        if not self.account_id and not self.card_id:
            raise ValueError("Debes seleccionar una cuenta o una tarjeta destino")
        return self


class StatementImportResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    file_hash: str
    statement_period: str
    records_imported: int
    records_skipped: int
    balance_updated_count: int = 0
    historical_count: int = 0
    needs_review_count: int = 0
    pdf_closing_balance: Decimal | None = None
    account_balance_after: Decimal | None = None
    balance_discrepancy: Decimal | None = None
    status: str
    imported_at: datetime