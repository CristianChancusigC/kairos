import calendar
import uuid
from datetime import date, timedelta
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.inbound.http.schemas.dashboard import (
    AlertItem,
    BudgetStatusItem,
    CashflowSeriesResponse,
    CategoryBreakdownItem,
    DashboardSummaryResponse,
    GoalProgressItem,
)
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    FinancialAccountModel,
    PaymentCardModel,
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


def _month_bounds(month_year: str) -> tuple[date, date, int]:
    year, month = map(int, month_year.split("-"))
    days_in_month = calendar.monthrange(year, month)[1]
    return date(year, month, 1), date(year, month, days_in_month), days_in_month


def _build_scope_conditions(
    db: Session,
    user_id: uuid.UUID,
    bank_id: uuid.UUID | None,
    account_id: uuid.UUID | None,
) -> tuple[list, bool]:
    """Devuelve condiciones SQLAlchemy para filtrar movimientos por banco/cuenta y si el alcance está vacío."""
    if account_id is not None:
        acc_stmt = select(FinancialAccountModel.id).where(
            FinancialAccountModel.user_id == user_id,
            FinancialAccountModel.id == account_id,
        )
        if bank_id is not None:
            acc_stmt = acc_stmt.where(FinancialAccountModel.bank_id == bank_id)

        if db.scalar(acc_stmt) is None:
            return [], True

        linked_card_ids = list(
            db.scalars(
                select(PaymentCardModel.id).where(
                    PaymentCardModel.user_id == user_id,
                    PaymentCardModel.linked_account_id == account_id,
                )
            ).all()
        )
        if linked_card_ids:
            return [
                or_(
                    TransactionModel.account_id == account_id,
                    TransactionModel.card_id.in_(linked_card_ids),
                )
            ], False
        return [TransactionModel.account_id == account_id], False

    if bank_id is not None:
        bank_account_ids = list(
            db.scalars(
                select(FinancialAccountModel.id).where(
                    FinancialAccountModel.user_id == user_id,
                    FinancialAccountModel.bank_id == bank_id,
                )
            ).all()
        )
        bank_card_ids = list(
            db.scalars(
                select(PaymentCardModel.id).where(
                    PaymentCardModel.user_id == user_id,
                    PaymentCardModel.bank_id == bank_id,
                )
            ).all()
        )
        parts = []
        if bank_account_ids:
            parts.append(TransactionModel.account_id.in_(bank_account_ids))
        if bank_card_ids:
            parts.append(TransactionModel.card_id.in_(bank_card_ids))
        if not parts:
            return [], True
        return [or_(*parts)], False

    return [], False


@router.get("/summary", response_model=DashboardSummaryResponse)
def get_dashboard_summary(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    month_year: str | None = Query(
        default=None, pattern=r"^(all|\d{4}-(0[1-9]|1[0-2]))$"
    ),
    bank_id: uuid.UUID | None = Query(default=None),
    account_id: uuid.UUID | None = Query(default=None),
) -> DashboardSummaryResponse:
    today = date.today()
    current_month = today.strftime("%Y-%m")
    is_all_time = month_year == "all"
    target_month = "all" if is_all_time else (month_year or current_month)
    budgets_month = current_month if is_all_time else target_month

    if is_all_time:
        start_date = None
        end_date = None
        days_in_month = 0
        days_elapsed = 0
    else:
        start_date, end_date, days_in_month = _month_bounds(target_month)
        year, month = map(int, target_month.split("-"))
        if year == today.year and month == today.month:
            days_elapsed = max(today.day, 1)
        elif end_date < today:
            days_elapsed = days_in_month
        else:
            days_elapsed = 0

    # 1. Saldo total en cuentas activas (global o filtrado por banco/cuenta)
    balance_stmt = select(
        func.coalesce(func.sum(FinancialAccountModel.current_balance), 0)
    ).where(
        FinancialAccountModel.user_id == current_user.id,
        FinancialAccountModel.is_active.is_(True),
    )
    if bank_id is not None:
        balance_stmt = balance_stmt.where(FinancialAccountModel.bank_id == bank_id)
    if account_id is not None:
        balance_stmt = balance_stmt.where(FinancialAccountModel.id == account_id)

    total_balance = db.scalar(balance_stmt) or Decimal("0.00")

    # 2. Ingresos y gastos del periodo (mes específico o histórico completo)
    scope_conditions, empty_scope = _build_scope_conditions(
        db, current_user.id, bank_id, account_id
    )

    tx_stmt = select(TransactionModel).where(
        TransactionModel.user_id == current_user.id,
        TransactionModel.transaction_type.in_(
            [TransactionType.INCOME, TransactionType.EXPENSE]
        ),
        *scope_conditions,
    )
    if start_date is not None and end_date is not None:
        tx_stmt = tx_stmt.where(
            TransactionModel.transaction_date >= start_date,
            TransactionModel.transaction_date <= end_date,
        )

    period_txs = [] if empty_scope else list(db.scalars(tx_stmt).all())

    monthly_income = Decimal("0.00")
    monthly_expenses = Decimal("0.00")
    spent_by_category: dict = {}
    uncategorized_spent = Decimal("0.00")
    distinct_months: set[str] = set()

    for tx in period_txs:
        distinct_months.add(tx.transaction_date.strftime("%Y-%m"))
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
    savings_rate_pct = (
        _q2((net_cash_flow / monthly_income) * Decimal(100))
        if monthly_income > 0
        else None
    )

    if is_all_time:
        months_covered = len(distinct_months)
        projected_expenses = (
            _q2(monthly_expenses / Decimal(months_covered))
            if months_covered > 0
            else Decimal("0.00")
        )
    else:
        months_covered = 1
        if days_elapsed > 0:
            daily_avg = monthly_expenses / Decimal(days_elapsed)
            projected_expenses = _q2(daily_avg * Decimal(days_in_month))
        else:
            projected_expenses = Decimal("0.00")

    # 3. Presupuestos del mes (en modo histórico se evalúan contra el mes actual) + alertas
    budgets = list(
        db.scalars(
            select(BudgetModel).where(
                BudgetModel.user_id == current_user.id,
                BudgetModel.month_year == budgets_month,
            )
        ).all()
    )

    if is_all_time:
        b_start, b_end, _ = _month_bounds(budgets_month)
        budget_spent_by_category: dict = {}
        for tx in period_txs:
            if (
                tx.transaction_type == TransactionType.EXPENSE
                and tx.category_id
                and b_start <= tx.transaction_date <= b_end
            ):
                budget_spent_by_category[tx.category_id] = (
                    budget_spent_by_category.get(tx.category_id, Decimal("0.00"))
                    + tx.amount
                )
    else:
        budget_spent_by_category = spent_by_category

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
        spent = budget_spent_by_category.get(b.category_id, Decimal("0.00"))
        remaining = b.limit_amount - spent
        pct = (
            _q2((spent / b.limit_amount) * Decimal(100))
            if b.limit_amount > 0
            else Decimal("0.00")
        )
        cat_name = categories.get(b.category_id, "Sin categoría")

        if pct >= Decimal("100.00"):
            b_status = "exceeded"
            alerts.append(
                AlertItem(
                    severity="critical",
                    title=f"Presupuesto excedido ({budgets_month}): {cat_name}",
                    message=f"Has gastado ${spent:.2f} de ${b.limit_amount:.2f} ({pct}%).",
                )
            )
        elif pct >= Decimal("80.00"):
            b_status = "warning"
            alerts.append(
                AlertItem(
                    severity="warning",
                    title=f"Presupuesto al {pct}% ({budgets_month}): {cat_name}",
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

    if not is_all_time and monthly_income > 0 and projected_expenses > monthly_income:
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

    # 4. Objetivos financieros (siempre globales acumulados)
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
            min(
                _q2((g.current_amount / g.target_amount) * Decimal(100)),
                Decimal("100.00"),
            )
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
        budgets_month=budgets_month,
        months_covered=months_covered,
        total_accounts_balance=_q2(Decimal(total_balance)),
        monthly_income=_q2(monthly_income),
        monthly_expenses=_q2(monthly_expenses),
        net_cash_flow=_q2(net_cash_flow),
        savings_rate_pct=savings_rate_pct,
        projected_monthly_expenses=projected_expenses,
        days_elapsed=days_elapsed,
        days_in_month=days_in_month,
        budgets=budget_items,
        goals=goal_items,
        alerts=alerts,
        expenses_by_category=expenses_by_category,
    )


_MONTH_SHORT_ES = (
    "",
    "ene",
    "feb",
    "mar",
    "abr",
    "may",
    "jun",
    "jul",
    "ago",
    "sep",
    "oct",
    "nov",
    "dic",
)
_MONTHS_BACK_BY_PERIOD: dict[str, int] = {
    "3M": 3,
    "6M": 6,
    "1A": 12,
}


def _shift_month(year: int, month: int, delta_months: int) -> tuple[int, int]:
    total = (year * 12 + (month - 1)) + delta_months
    return total // 12, (total % 12) + 1


def _bucket_key(d: date, bucket: Literal["day", "week", "month"]) -> str:
    if bucket == "day":
        return d.isoformat()
    if bucket == "month":
        return d.strftime("%Y-%m")
    monday = d - timedelta(days=d.weekday())
    return monday.isoformat()


def _bucket_label(key: str, bucket: Literal["day", "week", "month"]) -> str:
    if bucket == "month":
        year, month = map(int, key.split("-"))
        return f"{_MONTH_SHORT_ES[month]} {str(year)[-2:]}"
    d = date.fromisoformat(key)
    return f"{d.day:02d} {_MONTH_SHORT_ES[d.month]}"


@router.get("/cashflow", response_model=CashflowSeriesResponse)
def get_dashboard_cashflow(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    period: Literal["30D", "3M", "6M", "1A", "ALL"] = Query(default="6M"),
    month_year: str | None = Query(
        default=None, pattern=r"^(all|\d{4}-(0[1-9]|1[0-2]))$"
    ),
    bank_id: uuid.UUID | None = Query(default=None),
    account_id: uuid.UUID | None = Query(default=None),
) -> CashflowSeriesResponse:
    """
    Serie histórica de ingresos vs. gastos reales (excluyendo traspasos y pagos de TC):
    - En '30D': curva diaria ACUMULADA ('cumulative') ideal para salario mensual único.
    - En '3M'/'6M'/'1A'/'ALL': totales mensuales agrupados ('monthly_bars').
    """
    scope_conditions, empty_scope = _build_scope_conditions(
        db, current_user.id, bank_id, account_id
    )
    default_mode: Literal["cumulative", "monthly_bars"] = (
        "cumulative" if period == "30D" else "monthly_bars"
    )
    if empty_scope:
        return CashflowSeriesResponse(
            mode=default_mode, labels=[], income=[], expense=[], has_data=False
        )

    today = date.today()
    is_specific_month = bool(month_year and month_year != "all")

    base_stmt = select(
        TransactionModel.transaction_date,
        TransactionModel.transaction_type,
        TransactionModel.amount,
    ).where(
        TransactionModel.user_id == current_user.id,
        TransactionModel.transaction_type.in_(
            [TransactionType.INCOME, TransactionType.EXPENSE]
        ),
        *scope_conditions,
    )

    # 1. Vista diaria acumulada (30D o mes puntual): muestra "techo de ingresos vs gasto progresivo"
    if period == "30D":
        if is_specific_month and month_year is not None:
            start_date, month_end, _ = _month_bounds(month_year)
            end_date = min(month_end, today) if month_end >= today and start_date <= today else month_end
        else:
            start_date = today - timedelta(days=29)
            end_date = today

        rows = list(
            db.execute(
                base_stmt.where(
                    TransactionModel.transaction_date >= start_date,
                    TransactionModel.transaction_date <= end_date,
                )
            ).all()
        )
        keys: list[str] = []
        cursor = start_date
        while cursor <= end_date:
            keys.append(_bucket_key(cursor, "day"))
            cursor += timedelta(days=1)

        daily_income = {k: Decimal("0.00") for k in keys}
        daily_expense = {k: Decimal("0.00") for k in keys}
        has_data = False
        for tx_date, tx_type, amount in rows:
            key = _bucket_key(tx_date, "day")
            if key in daily_income:
                if tx_type == TransactionType.INCOME:
                    daily_income[key] += amount
                else:
                    daily_expense[key] += amount
                has_data = True

        cum_inc = Decimal("0.00")
        cum_exp = Decimal("0.00")
        inc_series: list[float] = []
        exp_series: list[float] = []
        for k in keys:
            cum_inc += daily_income[k]
            cum_exp += daily_expense[k]
            inc_series.append(float(_q2(cum_inc)))
            exp_series.append(float(_q2(cum_exp)))

        return CashflowSeriesResponse(
            mode="cumulative",
            labels=[_bucket_label(k, "day") for k in keys],
            income=inc_series,
            expense=exp_series,
            has_data=has_data,
        )

    # 2. Vista de barras mensuales agrupadas ('ALL', '3M', '6M', '1A')
    if period == "ALL":
        if is_specific_month and month_year is not None:
            _, month_end, _ = _month_bounds(month_year)
            base_stmt = base_stmt.where(TransactionModel.transaction_date <= month_end)
        rows = list(db.execute(base_stmt).all())
        if not rows:
            return CashflowSeriesResponse(
                mode="monthly_bars", labels=[], income=[], expense=[], has_data=False
            )

        min_d = min(r[0] for r in rows)
        max_d = max(r[0] for r in rows)
        keys = []
        y, m = min_d.year, min_d.month
        while (y < max_d.year) or (y == max_d.year and m <= max_d.month):
            keys.append(f"{y:04d}-{m:02d}")
            m += 1
            if m > 12:
                m = 1
                y += 1

        income_map = {k: Decimal("0.00") for k in keys}
        expense_map = {k: Decimal("0.00") for k in keys}
        for tx_date, tx_type, amount in rows:
            key = _bucket_key(tx_date, "month")
            if key in income_map:
                if tx_type == TransactionType.INCOME:
                    income_map[key] += amount
                else:
                    expense_map[key] += amount

        return CashflowSeriesResponse(
            mode="monthly_bars",
            labels=[_bucket_label(k, "month") for k in keys],
            income=[float(_q2(income_map[k])) for k in keys],
            expense=[float(_q2(expense_map[k])) for k in keys],
            has_data=True,
        )

    months_count = _MONTHS_BACK_BY_PERIOD[period]
    if is_specific_month and month_year is not None:
        end_year, end_month = map(int, month_year.split("-"))
    else:
        end_year, end_month = today.year, today.month

    start_year, start_month = _shift_month(end_year, end_month, -(months_count - 1))
    start_date = date(start_year, start_month, 1)
    _, end_date, _ = _month_bounds(f"{end_year:04d}-{end_month:02d}")

    rows = list(
        db.execute(
            base_stmt.where(
                TransactionModel.transaction_date >= start_date,
                TransactionModel.transaction_date <= end_date,
            )
        ).all()
    )

    keys = []
    for i in range(months_count):
        yy, mm = _shift_month(start_year, start_month, i)
        keys.append(f"{yy:04d}-{mm:02d}")

    income_map = {k: Decimal("0.00") for k in keys}
    expense_map = {k: Decimal("0.00") for k in keys}
    has_data = False
    for tx_date, tx_type, amount in rows:
        key = _bucket_key(tx_date, "month")
        if key in income_map:
            if tx_type == TransactionType.INCOME:
                income_map[key] += amount
            else:
                expense_map[key] += amount
            has_data = True

    return CashflowSeriesResponse(
        mode="monthly_bars",
        labels=[_bucket_label(k, "month") for k in keys],
        income=[float(_q2(income_map[k])) for k in keys],
        expense=[float(_q2(expense_map[k])) for k in keys],
        has_data=has_data,
    )
