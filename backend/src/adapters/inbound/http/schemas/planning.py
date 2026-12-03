import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


# --- Budgets ---
class BudgetCreate(BaseModel):
    category_id: uuid.UUID
    month_year: str = Field(..., pattern=r"^\d{4}-(0[1-9]|1[0-2])$")  # YYYY-MM
    limit_amount: Decimal = Field(..., gt=Decimal("0.00"))


class BudgetUpdate(BaseModel):
    limit_amount: Decimal = Field(..., gt=Decimal("0.00"))


class BudgetResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    category_id: uuid.UUID
    month_year: str
    limit_amount: Decimal


# --- Financial Goals ---
GoalPriority = Literal["high", "medium", "low"]
GoalStatus = Literal["active", "completed", "paused"]


class GoalCreate(BaseModel):
    linked_account_id: uuid.UUID | None = None
    name: str = Field(..., min_length=1, max_length=120)
    description: str | None = None
    target_amount: Decimal = Field(..., gt=Decimal("0.00"))
    current_amount: Decimal = Field(default=Decimal("0.00"), ge=Decimal("0.00"))
    deadline: date
    priority: GoalPriority = "medium"


class GoalUpdate(BaseModel):
    linked_account_id: uuid.UUID | None = None
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    target_amount: Decimal | None = Field(default=None, gt=Decimal("0.00"))
    deadline: date | None = None
    priority: GoalPriority | None = None
    status: GoalStatus | None = None


class GoalResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    linked_account_id: uuid.UUID | None
    name: str
    description: str | None
    target_amount: Decimal
    current_amount: Decimal
    deadline: date
    priority: str
    status: str
    created_at: datetime


class GoalContributionCreate(BaseModel):
    transaction_id: uuid.UUID | None = None
    amount: Decimal = Field(..., gt=Decimal("0.00"))
    contribution_date: date
    notes: str | None = Field(default=None, max_length=255)


class GoalContributionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    goal_id: uuid.UUID
    transaction_id: uuid.UUID | None
    amount: Decimal
    contribution_date: date
    notes: str | None