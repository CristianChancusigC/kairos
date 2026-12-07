import calendar
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.dashboard import (
    AlertItem,
    BudgetStatusItem,
    CategoryBreakdownItem,
    DashboardSummaryResponse,
    GoalProgressItem,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    UserModel,
)
from src.adapters.outbound.persistence.models.planning import (
    BudgetModel,
    FinancialGoalModel,
)
from src.adapters.outbound.persistence.models.transactions import (
    CategoryModel,
    TransactionModel,
)
from src.domain.enums import TransactionType

router = APIRouter(prefix="/dashboard", tags=["Dashboard"])


def _q2(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


@router.get("/summary", response_model=DashboardSummaryResponse)
def get_dashboard_summary(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    month_year: str | None = Query(
        default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$"
    ),
) -> DashboardSummaryResponse:
    today = date.today()
    target_month = month_year or today.strftime("%Y-%m")
    year, month = map(int, target_month.split("-"))

    days_in_month = calendar.monthrange(year, month)[1]
    start_date = date(year, month, 1)
    end_date = date(year, month, days_in_month)

    if year == today.year and month == today.month:
        days_elapsed = max(today.day, 1)
    elif end_date < today:
        days_elapsed = days_in_month
    else:
        days_elapsed = 0

    # 1. Saldo total en cuentas activas
    total_balance = db.scalar(
        select(func.coalesce(func.sum(FinancialAccountModel.current_balance), 0)).where(
            FinancialAccountModel.user_id == current_user.id,
            FinancialAccountModel.is_active.is_(True),
        )
    ) or Decimal("0.00")

    # 2. Ingresos y gastos del mes (excluye transfer_in / transfer_out)
    monthly_txs = list(
        db.scalars(
            select(TransactionModel).where(
                TransactionModel.user_id == current_user.id,
                TransactionModel.transaction_date >= start_date,
                TransactionModel.transaction_date <= end_date,
                TransactionModel.transaction_type.in_([TransactionType.INCOME, TransactionType.EXPENSE]),
            )
        ).all()
    )

    monthly_income = Decimal("0.00")
    monthly_expenses = Decimal("0.00")
    spent_by_category: dict = {}
    uncategorized_spent = Decimal("0.00")

    for tx in monthly_txs:
        if tx.transaction_type == TransactionType.INCOME:
            monthly_income += tx.amount
        elif tx.transaction_type == TransactionType.EXPENSE:
            monthly_expenses += tx.amount
            if tx.category_id:
                spent_by_category[tx.category_id] = (
                    spent_by_category.get(tx.category_id, Decimal("0.00")) + tx.amount
                )
            else:
                uncategorized_spent += tx.amount

    net_cash_flow = monthly_income - monthly_expenses

    if days_elapsed > 0:
        daily_avg = monthly_expenses / Decimal(days_elapsed)
        projected_expenses = _q2(daily_avg * Decimal(days_in_month))
    else:
        projected_expenses = Decimal("0.00")

    # 3. Presupuestos del mes + alertas
    budgets = list(
        db.scalars(
            select(BudgetModel).where(
                BudgetModel.user_id == current_user.id,
                BudgetModel.month_year == target_month,
            )
        ).all()
    )

    categories = {
        c.id: c.name
        for c in db.scalars(
            select(CategoryModel).where(
                or_(
                    CategoryModel.user_id.is_(None),
                    CategoryModel.user_id == current_user.id,
                )
            )
        ).all()
    }

    expenses_by_category: list[CategoryBreakdownItem] = []
    for cat_id, spent in spent_by_category.items():
        pct_exp = (
            _q2((spent / monthly_expenses) * Decimal(100))
            if monthly_expenses > 0
            else Decimal("0.00")
        )
        expenses_by_category.append(
            CategoryBreakdownItem(
                category_id=cat_id,
                category_name=categories.get(cat_id, "Sin categoría"),
                spent_amount=_q2(spent),
                percentage_of_expenses=pct_exp,
            )
        )

    if uncategorized_spent > 0:
        pct_uncat = (
            _q2((uncategorized_spent / monthly_expenses) * Decimal(100))
            if monthly_expenses > 0
            else Decimal("0.00")
        )
        expenses_by_category.append(
            CategoryBreakdownItem(
                category_id=None,
                category_name="Sin categoría",
                spent_amount=_q2(uncategorized_spent),
                percentage_of_expenses=pct_uncat,
            )
        )

    expenses_by_category.sort(key=lambda item: item.spent_amount, reverse=True)

    budget_items: list[BudgetStatusItem] = []
    alerts: list[AlertItem] = []

    for b in budgets:
        spent = spent_by_category.get(b.category_id, Decimal("0.00"))
        remaining = b.limit_amount - spent
        pct = _q2((spent / b.limit_amount) * Decimal(100)) if b.limit_amount > 0 else Decimal("0.00")
        cat_name = categories.get(b.category_id, "Sin categoría")

        if pct >= Decimal("100.00"):
            b_status = "exceeded"
            alerts.append(
                AlertItem(
                    severity="critical",
                    title=f"Presupuesto excedido: {cat_name}",
                    message=f"Has gastado ${spent:.2f} de ${b.limit_amount:.2f} ({pct}%).",
                )
            )
        elif pct >= Decimal("80.00"):
            b_status = "warning"
            alerts.append(
                AlertItem(
                    severity="warning",
                    title=f"Presupuesto al {pct}%: {cat_name}",
                    message=f"Llevas ${spent:.2f} de ${b.limit_amount:.2f}. Quedan ${remaining:.2f}.",
                )
            )
        else:
            b_status = "ok"

        budget_items.append(
            BudgetStatusItem(
                budget_id=b.id,
                category_id=b.category_id,
                category_name=cat_name,
                limit_amount=b.limit_amount,
                spent_amount=spent,
                remaining_amount=remaining,
                percentage_used=pct,
                status=b_status,
            )
        )

    if monthly_income > 0 and projected_expenses > monthly_income:
        alerts.append(
            AlertItem(
                severity="warning",
                title="Proyección de gasto supera ingresos",
                message=(
                    f"Al ritmo actual cerrarías el mes con ${projected_expenses:.2f} en gastos "
                    f"frente a ${monthly_income:.2f} en ingresos."
                ),
            )
        )

    # 4. Objetivos financieros
    goals = list(
        db.scalars(
            select(FinancialGoalModel)
            .where(FinancialGoalModel.user_id == current_user.id)
            .order_by(FinancialGoalModel.deadline.asc())
        ).all()
    )

    goal_items: list[GoalProgressItem] = []
    for g in goals:
        remaining_goal = max(g.target_amount - g.current_amount, Decimal("0.00"))
        pct_goal = (
            min(_q2((g.current_amount / g.target_amount) * Decimal(100)), Decimal("100.00"))
            if g.target_amount > 0
            else Decimal("0.00")
        )
        goal_items.append(
            GoalProgressItem(
                goal_id=g.id,
                name=g.name,
                priority=g.priority,
                status=g.status,
                target_amount=g.target_amount,
                current_amount=g.current_amount,
                remaining_amount=remaining_goal,
                percentage_completed=pct_goal,
                deadline=g.deadline,
            )
        )

    return DashboardSummaryResponse(
        month_year=target_month,
        total_accounts_balance=_q2(Decimal(total_balance)),
        monthly_income=_q2(monthly_income),
        monthly_expenses=_q2(monthly_expenses),
        net_cash_flow=_q2(net_cash_flow),
        projected_monthly_expenses=projected_expenses,
        days_elapsed=days_elapsed,
        days_in_month=days_in_month,
        budgets=budget_items,
        goals=goal_items,
        alerts=alerts,
        expenses_by_category=expenses_by_category,
    )