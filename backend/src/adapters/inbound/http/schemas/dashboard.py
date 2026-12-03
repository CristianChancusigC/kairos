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


class DashboardSummaryResponse(BaseModel):
    month_year: str
    total_accounts_balance: Decimal
    monthly_income: Decimal
    monthly_expenses: Decimal
    net_cash_flow: Decimal
    projected_monthly_expenses: Decimal
    days_elapsed: int
    days_in_month: int
    budgets: list[BudgetStatusItem]
    goals: list[GoalProgressItem]
    alerts: list[AlertItem]