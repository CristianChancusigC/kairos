import uuid
from datetime import date
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel


class BudgetStatusItem(BaseModel):
    budget_id: uuid.UUID
    category_id: uuid.UUID
    category_name: str
    limit_amount: Decimal
    spent_amount: Decimal
    remaining_amount: Decimal
    percentage_used: Decimal
    status: Literal["ok", "warning", "exceeded"]


class GoalProgressItem(BaseModel):
    goal_id: uuid.UUID
    name: str
    priority: str
    status: str
    target_amount: Decimal
    current_amount: Decimal
    remaining_amount: Decimal
    percentage_completed: Decimal
    deadline: date


class AlertItem(BaseModel):
    severity: Literal["warning", "critical"]
    title: str
    message: str

class CategoryBreakdownItem(BaseModel):
    category_id: uuid.UUID | None
    category_name: str
    spent_amount: Decimal
    percentage_of_expenses: Decimal

class DashboardSummaryResponse(BaseModel):
    month_year: str
    budgets_month: str
    months_covered: int
    total_accounts_balance: Decimal
    monthly_income: Decimal
    monthly_expenses: Decimal
    net_cash_flow: Decimal
    savings_rate_pct: Decimal | None = None
    projected_monthly_expenses: Decimal
    days_elapsed: int
    days_in_month: int
    budgets: list[BudgetStatusItem]
    goals: list[GoalProgressItem]
    alerts: list[AlertItem]
    expenses_by_category: list[CategoryBreakdownItem]


class CashflowSeriesResponse(BaseModel):
    mode: Literal["cumulative", "monthly_bars"] = "monthly_bars"
    labels: list[str]
    income: list[float]
    expense: list[float]
    has_data: bool
