import calendar
import re
import uuid
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from openai import OpenAIError
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, or_, select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.outbound.ai.provider_adapter import get_ai_provider
from src.adapters.outbound.ai.rate_limiter import consume_ai_quota, get_ai_quota_status
from src.adapters.outbound.persistence.db import get_db
from src.adapters.outbound.persistence.models.identity import (
    BankModel,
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
from src.config import settings
from src.domain.enums import TransactionType
from src.ports.ai_provider import AIProviderPort

router = APIRouter(prefix="/ai", tags=["AI"])

MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


class AutoCategorizeRequest(BaseModel):
    start_date: date | None = None
    end_date: date | None = None
    limit: int = Field(default=200, ge=1, le=500)


class AutoCategorizeResponse(BaseModel):
    processed: int
    categorized: int
    uncategorized: int
    remaining_uncategorized: int = 0
    remaining_today: int | None = None
    daily_limit: int | None = None


@router.post("/categorize", response_model=AutoCategorizeResponse)
def auto_categorize_transactions(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
    payload: AutoCategorizeRequest | None = None,
    limit: int | None = None,
) -> AutoCategorizeResponse:
    start_date = payload.start_date if payload else None
    end_date = payload.end_date if payload else None
    if start_date and end_date and start_date > end_date:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="La fecha inicial no puede ser posterior a la fecha final.",
        )

    effective_limit = payload.limit if payload else (limit if limit is not None else 200)
    effective_limit = max(1, min(effective_limit, 500))

    categories = list(
        db.scalars(
            select(CategoryModel).where(
                or_(
                    CategoryModel.user_id.is_(None),
                    CategoryModel.user_id == current_user.id,
                )
            )
        ).all()
    )
    if not categories:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Crea al menos una categoría antes de ejecutar la clasificación automática",
        )

    conditions: list[Any] = [
        TransactionModel.user_id == current_user.id,
        TransactionModel.category_id.is_(None),
        TransactionModel.transaction_type.in_(
            [TransactionType.INCOME, TransactionType.EXPENSE]
        ),
    ]
    if start_date is not None:
        conditions.append(TransactionModel.transaction_date >= start_date)
    if end_date is not None:
        conditions.append(TransactionModel.transaction_date <= end_date)

    total_matching = int(
        db.scalar(select(func.count(TransactionModel.id)).where(*conditions)) or 0
    )
    if total_matching == 0:
        return AutoCategorizeResponse(
            processed=0, categorized=0, uncategorized=0, remaining_uncategorized=0
        )

    pending_txs = list(
        db.scalars(
            select(TransactionModel)
            .where(*conditions)
            .order_by(desc(TransactionModel.transaction_date), desc(TransactionModel.created_at))
            .limit(effective_limit)
        ).all()
    )

    quota = consume_ai_quota(
        db, str(current_user.id), bool(getattr(current_user, "ai_unlimited", False))
    )

    cat_by_name = {c.name: c.id for c in categories}
    batch_input = [{"id": str(tx.id), "description": tx.description} for tx in pending_txs]

    try:
        assignments = ai_provider.categorize_batch(
            transactions=batch_input,
            categories=list(cat_by_name.keys()),
        )
    except OpenAIError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="No se pudo completar la clasificación con el proveedor de IA. Intenta con un rango más pequeño.",
        ) from exc

    categorized = 0
    for tx in pending_txs:
        assigned_name = assignments.get(str(tx.id))
        if assigned_name and assigned_name in cat_by_name:
            tx.category_id = cat_by_name[assigned_name]
            categorized += 1

    db.commit()
    return AutoCategorizeResponse(
        processed=len(pending_txs),
        categorized=categorized,
        uncategorized=len(pending_txs) - categorized,
        remaining_uncategorized=max(total_matching - len(pending_txs), 0),
        remaining_today=quota["remaining"],
        daily_limit=quota["limit"],
    )


class StatementAIParseRequest(BaseModel):
    file_name: str = Field(default="estado-cuenta.pdf", max_length=200)
    sanitized_lines: list[str] = Field(..., min_length=1, max_length=350)


class StatementAIParsedTx(BaseModel):
    transaction_date: str
    description: str
    amount: Decimal
    transaction_type: Literal["income", "expense", "card_payment"]
    reference_number: str | None = None
    installment_current: int | None = None
    installment_total: int | None = None


class StatementAIParseResponse(BaseModel):
    statement_period: str
    opening_balance: Decimal | None = None
    closing_balance: Decimal | None = None
    transactions: list[StatementAIParsedTx]


ISO_DATE_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$")


@router.post("/parse-statement", response_model=StatementAIParseResponse)
def parse_statement_with_ai(
    payload: StatementAIParseRequest,
    _current_user: Annotated[UserModel, Depends(get_current_user)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
) -> StatementAIParseResponse:
    raw = ai_provider.parse_statement_lines(
        file_name=payload.file_name,
        sanitized_lines=payload.sanitized_lines,
    )
    fallback_period = date.today().strftime("%Y-%m")
    if not raw:
        return StatementAIParseResponse(statement_period=fallback_period, transactions=[])

    raw_period = str(raw.get("statement_period") or "").strip()
    statement_period = raw_period if MONTH_RE.match(raw_period) else fallback_period

    valid_txs: list[StatementAIParsedTx] = []
    for item in raw.get("transactions") or []:
        if not isinstance(item, dict):
            continue
        tx_date = str(item.get("transaction_date") or "").strip()
        if not ISO_DATE_RE.match(tx_date):
            continue
        try:
            date.fromisoformat(tx_date)
        except ValueError:
            continue
        desc = re.sub(r"\s+", " ", str(item.get("description") or "")).strip()[:120]
        if not desc:
            continue
        try:
            amount = _q2(Decimal(str(item.get("amount"))))
        except (InvalidOperation, ValueError, TypeError):
            continue
        if amount <= 0:
            continue

        raw_type = str(item.get("transaction_type") or "expense").lower()
        tx_type: Literal["income", "expense", "card_payment"] = (
            "income"
            if raw_type == "income"
            else ("card_payment" if raw_type == "card_payment" else "expense")
        )
        raw_ref = item.get("reference_number")
        ref_num = str(raw_ref).strip()[:64] if raw_ref else None

        inst_cur = item.get("installment_current")
        inst_tot = item.get("installment_total")
        cur_val = int(inst_cur) if isinstance(inst_cur, int) and inst_cur > 0 else None
        tot_val = int(inst_tot) if isinstance(inst_tot, int) and inst_tot > 0 else None

        valid_txs.append(
            StatementAIParsedTx(
                transaction_date=tx_date,
                description=desc,
                amount=amount,
                transaction_type=tx_type,
                reference_number=ref_num,
                installment_current=cur_val,
                installment_total=tot_val,
            )
        )

    if valid_txs and not MONTH_RE.match(raw_period):
        statement_period = valid_txs[0].transaction_date[:7]

    def _opt_dec(val: Any) -> Decimal | None:
        if val is None or val == "":
            return None
        try:
            return _q2(Decimal(str(val)))
        except (InvalidOperation, ValueError, TypeError):
            return None

    return StatementAIParseResponse(
        statement_period=statement_period,
        opening_balance=_opt_dec(raw.get("opening_balance")),
        closing_balance=_opt_dec(raw.get("closing_balance")),
        transactions=valid_txs,
    )


def _q2(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _month_bounds(month_year: str) -> tuple[date, date]:
    year, month = map(int, month_year.split("-"))
    days_in_month = calendar.monthrange(year, month)[1]
    return date(year, month, 1), date(year, month, days_in_month)


def _get_total_balance(db: Session, user_id: uuid.UUID) -> Decimal:
    raw = db.scalar(
        select(func.coalesce(func.sum(FinancialAccountModel.current_balance), 0)).where(
            FinancialAccountModel.user_id == user_id,
            FinancialAccountModel.is_active.is_(True),
        )
    )
    return _q2(Decimal(raw or 0))


def _load_monthly_series(db: Session, user_id: uuid.UUID) -> list[dict[str, Any]]:
    """Agrupa ingresos y gastos por mes YYYY-MM (solo lectura, en memoria ligera)."""
    rows = db.execute(
        select(
            TransactionModel.transaction_date,
            TransactionModel.transaction_type,
            TransactionModel.amount,
        ).where(
            TransactionModel.user_id == user_id,
            TransactionModel.transaction_type.in_(
                [TransactionType.INCOME, TransactionType.EXPENSE]
            ),
        )
    ).all()

    by_month: dict[str, dict[str, Decimal]] = {}
    for tx_date, tx_type, amount in rows:
        key = tx_date.strftime("%Y-%m")
        bucket = by_month.setdefault(
            key, {"income": Decimal("0.00"), "expenses": Decimal("0.00")}
        )
        if tx_type == TransactionType.INCOME:
            bucket["income"] += amount
        else:
            bucket["expenses"] += amount

    series: list[dict[str, Any]] = []
    for month_key in sorted(by_month.keys(), reverse=True):
        inc = _q2(by_month[month_key]["income"])
        exp = _q2(by_month[month_key]["expenses"])
        series.append(
            {
                "month": month_key,
                "income": inc,
                "expenses": exp,
                "net": _q2(inc - exp),
            }
        )
    return series


def _evaluate_purchase_risk(
    *,
    total_amount: Decimal,
    monthly_impact: Decimal,
    total_balance: Decimal,
    reference_income: Decimal,
    reference_net_flow: Decimal,
) -> Literal["low", "medium", "high"]:
    """Evalúa el riesgo considerando liquidez, cuota vs. ingresos y flujo mensual proyectado."""
    balance_after = total_balance - monthly_impact
    projected_net = reference_net_flow - monthly_impact

    if balance_after < 0:
        return "high"

    if total_balance > 0 and balance_after < (total_balance * Decimal("0.10")):
        return "high"

    income_ratio = (
        (monthly_impact / reference_income) if reference_income > 0 else None
    )
    if income_ratio is not None and income_ratio > Decimal("0.35"):
        return "high"

    if total_amount > total_balance and projected_net < 0:
        return "high"

    balance_ratio = (
        (monthly_impact / total_balance) if total_balance > 0 else Decimal(999)
    )

    # Compras muy pequeñas frente al saldo líquido disponible (<= 5% del saldo y <= $20 o con flujo positivo)
    if (
        balance_ratio <= Decimal("0.05")
        and (income_ratio is None or income_ratio <= Decimal("0.10"))
        and (projected_net >= 0 or monthly_impact <= Decimal("20.00"))
    ):
        return "low"

    if (
        projected_net >= 0
        and balance_ratio <= Decimal("0.20")
        and (income_ratio is None or income_ratio <= Decimal("0.15"))
    ):
        return "low"

    return "medium"


class PurchaseSimulationRequest(BaseModel):
    item_name: str = Field(min_length=1, max_length=120)
    amount: Decimal = Field(gt=0)
    installments: int = Field(default=1, ge=1, le=36)
    month_year: str | None = Field(default=None, pattern=r"^\d{4}-(0[1-9]|1[0-2])$")


class PurchaseSimulationResponse(BaseModel):
    item_name: str
    total_amount: Decimal
    installments: int
    monthly_impact: Decimal
    current_total_balance: Decimal
    balance_after_first_payment: Decimal
    current_net_cash_flow: Decimal
    projected_net_cash_flow: Decimal
    risk_level: Literal["low", "medium", "high"]
    recommendation: str
    reference_basis: str = ""
    reference_income: Decimal = Decimal("0.00")
    reference_expenses: Decimal = Decimal("0.00")
    months_analyzed: int = 1
    planned_purchase_month: str = ""
    months_until_purchase: int = 0
    projected_balance_at_purchase: Decimal = Decimal("0.00")
    remaining_today: int | None = None
    daily_limit: int | None = None


class ChatHistoryItem(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(min_length=1, max_length=1000)


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)
    history: list[ChatHistoryItem] = Field(default_factory=list, max_length=6)


class ChatResponse(BaseModel):
    reply: str
    tools_used: list[str]
    remaining_today: int | None = None
    daily_limit: int | None = None


def _months_diff(from_month: str, to_month: str) -> int:
    fy, fm = map(int, from_month.split("-"))
    ty, tm = map(int, to_month.split("-"))
    return (ty - fy) * 12 + (tm - fm)


def _compute_simulation_baseline(
    db: Session,
    user_id: uuid.UUID,
) -> dict[str, Any]:
    """Calcula saldo actual y promedio real mensual (hasta 6 meses cerrados recientes)."""
    today = date.today()
    current_month = today.strftime("%Y-%m")
    total_balance = _get_total_balance(db, user_id)
    series = _load_monthly_series(db, user_id)
    by_month = {entry["month"]: entry for entry in series}

    # Priorizar hasta 6 meses cerrados recientes para evitar sesgo de un mes en curso incompleto.
    closed_months = [m for m in series if m["month"] < current_month][:6]
    sample = closed_months if closed_months else series[:6]

    if sample:
        count = Decimal(len(sample))
        avg_income = _q2(sum((m["income"] for m in sample), Decimal("0.00")) / count)
        avg_expenses = _q2(
            sum((m["expenses"] for m in sample), Decimal("0.00")) / count
        )
        avg_net = _q2(avg_income - avg_expenses)
        basis = (
            f"Promedio últimos {len(sample)} meses"
            if len(sample) > 1
            else f"Mes {sample[0]['month']}"
        )
        months_analyzed = len(sample)
    else:
        avg_income = Decimal("0.00")
        avg_expenses = Decimal("0.00")
        avg_net = Decimal("0.00")
        basis = f"Mes actual ({current_month})"
        months_analyzed = 0

    cur = by_month.get(current_month)
    return {
        "total_balance": total_balance,
        "reference_income": avg_income,
        "reference_expenses": avg_expenses,
        "reference_net_flow": avg_net,
        "reference_basis": basis,
        "months_analyzed": months_analyzed,
        "current_month": current_month,
        "current_month_income": cur["income"] if cur else Decimal("0.00"),
        "current_month_expenses": cur["expenses"] if cur else Decimal("0.00"),
    }


@router.post("/simulate-purchase", response_model=PurchaseSimulationResponse)
def simulate_purchase(
    payload: PurchaseSimulationRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
) -> PurchaseSimulationResponse:
    baseline = _compute_simulation_baseline(db, current_user.id)
    current_month: str = baseline["current_month"]
    planned_month = payload.month_year or current_month
    months_until = _months_diff(current_month, planned_month)

    if months_until < 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="El mes planeado de compra debe ser el mes actual o un mes futuro.",
        )

    quota = consume_ai_quota(
        db, str(current_user.id), bool(getattr(current_user, "ai_unlimited", False))
    )

    total_balance: Decimal = baseline["total_balance"]
    ref_income: Decimal = baseline["reference_income"]
    ref_expenses: Decimal = baseline["reference_expenses"]
    net_flow: Decimal = baseline["reference_net_flow"]
    monthly_impact = _q2(payload.amount / Decimal(payload.installments))

    # Saldo proyectado al llegar el mes planeado según el flujo neto mensual promedio.
    projected_balance_at_purchase = _q2(total_balance + (net_flow * Decimal(months_until)))
    balance_after = _q2(projected_balance_at_purchase - monthly_impact)
    projected_net = _q2(net_flow - monthly_impact)

    risk = _evaluate_purchase_risk(
        total_amount=_q2(payload.amount),
        monthly_impact=monthly_impact,
        total_balance=projected_balance_at_purchase,
        reference_income=ref_income,
        reference_net_flow=net_flow,
    )

    suggested_monthly_saving = (
        _q2(payload.amount / Decimal(months_until)) if months_until > 0 else None
    )

    context = {
        "item_name": payload.item_name,
        "total_amount": str(_q2(payload.amount)),
        "installments": payload.installments,
        "monthly_impact": str(monthly_impact),
        "planned_purchase_month": planned_month,
        "months_until_purchase": months_until,
        "current_total_balance": str(total_balance),
        "projected_balance_at_purchase": str(projected_balance_at_purchase),
        "balance_after_first_payment": str(balance_after),
        "reference_basis": baseline["reference_basis"],
        "months_analyzed": baseline["months_analyzed"],
        "reference_monthly_income": str(ref_income),
        "reference_monthly_expenses": str(ref_expenses),
        "savings_rate_pct": (
            str(_q2((net_flow / ref_income) * Decimal(100))) if ref_income > 0 else None
        ),
        "current_net_cash_flow": str(net_flow),
        "projected_net_cash_flow": str(projected_net),
        "suggested_monthly_saving_until_purchase": (
            str(suggested_monthly_saving) if suggested_monthly_saving is not None else None
        ),
        "risk_level": risk,
    }
    recommendation = ai_provider.advise_purchase(context)

    return PurchaseSimulationResponse(
        item_name=payload.item_name,
        total_amount=_q2(payload.amount),
        installments=payload.installments,
        monthly_impact=monthly_impact,
        current_total_balance=total_balance,
        balance_after_first_payment=balance_after,
        current_net_cash_flow=net_flow,
        projected_net_cash_flow=projected_net,
        risk_level=risk,
        recommendation=recommendation,
        reference_basis=baseline["reference_basis"],
        reference_income=ref_income,
        reference_expenses=ref_expenses,
        months_analyzed=baseline["months_analyzed"],
        planned_purchase_month=planned_month,
        months_until_purchase=months_until,
        projected_balance_at_purchase=projected_balance_at_purchase,
        remaining_today=quota["remaining"],
        daily_limit=quota["limit"],
    )


class AIQuotaResponse(BaseModel):
    unlimited: bool
    limit: int | None
    remaining: int | None


@router.get("/quota", response_model=AIQuotaResponse)
def get_quota(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
) -> dict:
    return get_ai_quota_status(db, str(current_user.id), current_user.ai_unlimited)


# --- Herramientas de SOLO LECTURA precargadas para el Chat (nunca ejecutan SQL arbitrario) ---

def _tool_get_accounts_and_cards(db: Session, user_id: uuid.UUID) -> dict[str, Any]:
    banks = {
        b.id: b.name
        for b in db.scalars(
            select(BankModel).where(BankModel.user_id == user_id)
        ).all()
    }
    accounts = list(
        db.scalars(
            select(FinancialAccountModel)
            .where(
                FinancialAccountModel.user_id == user_id,
                FinancialAccountModel.is_active.is_(True),
            )
            .order_by(desc(FinancialAccountModel.current_balance))
        ).all()
    )
    cards = list(
        db.scalars(
            select(PaymentCardModel)
            .where(PaymentCardModel.user_id == user_id)
            .order_by(PaymentCardModel.name)
        ).all()
    )

    total_balance = _q2(sum((a.current_balance for a in accounts), Decimal("0.00")))
    return {
        "total_accounts_balance": str(total_balance),
        "accounts": [
            {
                "bank": banks.get(a.bank_id, "Banco"),
                "name": a.name,
                "type": a.account_type,
                "masked_number": a.masked_number,
                "balance": str(_q2(a.current_balance)),
            }
            for a in accounts
        ],
        "cards": [
            {
                "bank": banks.get(c.bank_id, "Banco"),
                "name": c.name,
                "type": c.card_type,
                "masked_number": c.masked_number,
                "credit_limit": str(_q2(c.credit_limit)) if c.credit_limit is not None else None,
            }
            for c in cards
        ],
    }


def _tool_get_financial_summary(
    db: Session,
    user_id: uuid.UUID,
    month_year: str | None = None,
    months_back: int = 6,
) -> dict[str, Any]:
    today = date.today()
    current_month = today.strftime("%Y-%m")
    raw_period = (month_year or current_month).strip().lower()
    is_all = raw_period == "all"
    period = "all" if is_all else (raw_period if MONTH_RE.match(raw_period) else current_month)
    clamped_months = max(1, min(int(months_back or 6), 12))

    total_balance = _get_total_balance(db, user_id)
    tx_stmt = select(TransactionModel).where(
        TransactionModel.user_id == user_id,
        TransactionModel.transaction_type.in_(
            [TransactionType.INCOME, TransactionType.EXPENSE]
        ),
    )
    if not is_all:
        start_date, end_date = _month_bounds(period)
        tx_stmt = tx_stmt.where(
            TransactionModel.transaction_date >= start_date,
            TransactionModel.transaction_date <= end_date,
        )

    txs = list(db.scalars(tx_stmt).all())
    income = Decimal("0.00")
    expenses = Decimal("0.00")
    by_cat: dict[uuid.UUID | None, Decimal] = {}

    for tx in txs:
        if tx.transaction_type == TransactionType.INCOME:
            income += tx.amount
        else:
            expenses += tx.amount
            by_cat[tx.category_id] = by_cat.get(tx.category_id, Decimal("0.00")) + tx.amount

    categories = {
        c.id: c.name
        for c in db.scalars(
            select(CategoryModel).where(
                or_(CategoryModel.user_id.is_(None), CategoryModel.user_id == user_id)
            )
        ).all()
    }

    top_categories = []
    for cat_id, spent in sorted(by_cat.items(), key=lambda kv: kv[1], reverse=True)[:8]:
        pct = _q2((spent / expenses) * Decimal(100)) if expenses > 0 else Decimal("0.00")
        top_categories.append(
            {
                "category": categories.get(cat_id, "Sin categoría") if cat_id else "Sin categoría",
                "spent": str(_q2(spent)),
                "pct": str(pct),
            }
        )

    series = _load_monthly_series(db, user_id)
    recent = series[:clamped_months]
    avg_sample = [m for m in series if m["month"] < current_month][:clamped_months] or recent
    if avg_sample:
        cnt = Decimal(len(avg_sample))
        avg_income = _q2(sum((m["income"] for m in avg_sample), Decimal("0.00")) / cnt)
        avg_expenses = _q2(sum((m["expenses"] for m in avg_sample), Decimal("0.00")) / cnt)
        avg_net = _q2(avg_income - avg_expenses)
    else:
        avg_income = avg_expenses = avg_net = Decimal("0.00")

    period_net = _q2(income - expenses)
    period_savings_rate = (
        str(_q2((period_net / income) * Decimal(100))) if income > 0 else None
    )

    transfer_stmt = select(func.coalesce(func.sum(TransactionModel.amount), 0)).where(
        TransactionModel.user_id == user_id,
        TransactionModel.transaction_type == TransactionType.TRANSFER_OUT,
    )
    if not is_all:
        start_date, end_date = _month_bounds(period)
        transfer_stmt = transfer_stmt.where(
            TransactionModel.transaction_date >= start_date,
            TransactionModel.transaction_date <= end_date,
        )
    internal_transfers_volume = _q2(Decimal(db.scalar(transfer_stmt) or 0))

    return {
        "period": period,
        "total_accounts_balance": str(total_balance),
        "period_income": str(_q2(income)),
        "period_expenses": str(_q2(expenses)),
        "period_net_flow": str(period_net),
        "period_savings_rate_pct": period_savings_rate,
        "internal_transfers_not_counted_as_expense": str(internal_transfers_volume),
        "top_expense_categories": top_categories,
        "monthly_averages": {
            "months_count": len(avg_sample),
            "avg_income": str(avg_income),
            "avg_expenses": str(avg_expenses),
            "avg_net": str(avg_net),
        },
        "recent_months": [
            {
                "month": m["month"],
                "income": str(m["income"]),
                "expenses": str(m["expenses"]),
                "net": str(m["net"]),
            }
            for m in recent
        ],
    }


def _tool_search_transactions(
    db: Session,
    user_id: uuid.UUID,
    *,
    query: str | None = None,
    month_year: str | None = None,
    transaction_type: str | None = None,
    category_name: str | None = None,
    sort_by: str | None = "date",
    limit: int = 10,
) -> dict[str, Any]:
    clamped_limit = max(1, min(int(limit or 10), 15))
    conditions: list[Any] = [TransactionModel.user_id == user_id]

    if transaction_type in {TransactionType.INCOME, TransactionType.EXPENSE}:
        conditions.append(TransactionModel.transaction_type == transaction_type)
    else:
        conditions.append(
            TransactionModel.transaction_type.in_(
                [TransactionType.INCOME, TransactionType.EXPENSE]
            )
        )

    if month_year and MONTH_RE.match(month_year.strip()):
        start_date, end_date = _month_bounds(month_year.strip())
        conditions.append(TransactionModel.transaction_date >= start_date)
        conditions.append(TransactionModel.transaction_date <= end_date)

    if query and query.strip():
        pattern = f"%{query.strip()[:60]}%"
        conditions.append(
            or_(
                TransactionModel.description.ilike(pattern),
                TransactionModel.notes.ilike(pattern),
            )
        )

    if category_name and category_name.strip():
        cat_pattern = f"%{category_name.strip()[:60]}%"
        matching_cat_ids = list(
            db.scalars(
                select(CategoryModel.id).where(
                    or_(
                        CategoryModel.user_id.is_(None),
                        CategoryModel.user_id == user_id,
                    ),
                    CategoryModel.name.ilike(cat_pattern),
                )
            ).all()
        )
        if not matching_cat_ids:
            return {
                "total_matching_count": 0,
                "total_matching_amount": "0.00",
                "showing": 0,
                "transactions": [],
            }
        conditions.append(TransactionModel.category_id.in_(matching_cat_ids))

    total_count, total_amount = db.execute(
        select(
            func.count(TransactionModel.id),
            func.coalesce(func.sum(TransactionModel.amount), 0),
        ).where(*conditions)
    ).one()

    order_clause = (
        desc(TransactionModel.amount)
        if sort_by == "amount"
        else desc(TransactionModel.transaction_date)
    )
    rows = list(
        db.scalars(
            select(TransactionModel)
            .where(*conditions)
            .order_by(order_clause, desc(TransactionModel.created_at))
            .limit(clamped_limit)
        ).all()
    )

    categories = {
        c.id: c.name
        for c in db.scalars(
            select(CategoryModel).where(
                or_(CategoryModel.user_id.is_(None), CategoryModel.user_id == user_id)
            )
        ).all()
    }
    accounts = {
        a.id: a.name
        for a in db.scalars(
            select(FinancialAccountModel).where(FinancialAccountModel.user_id == user_id)
        ).all()
    }
    cards = {
        c.id: c.name
        for c in db.scalars(
            select(PaymentCardModel).where(PaymentCardModel.user_id == user_id)
        ).all()
    }

    return {
        "total_matching_count": int(total_count or 0),
        "total_matching_amount": str(_q2(Decimal(total_amount or 0))),
        "showing": len(rows),
        "transactions": [
            {
                "date": str(tx.transaction_date),
                "description": tx.description[:50],
                "amount": str(_q2(tx.amount)),
                "type": tx.transaction_type,
                "category": categories.get(tx.category_id, "Sin categoría")
                if tx.category_id
                else "Sin categoría",
                "origin": accounts.get(tx.account_id)
                or cards.get(tx.card_id)
                or "Sin origen",
            }
            for tx in rows
        ],
    }


def _tool_get_goals_and_budgets(
    db: Session,
    user_id: uuid.UUID,
    month_year: str | None = None,
) -> dict[str, Any]:
    target_month = (
        month_year.strip()
        if month_year and MONTH_RE.match(month_year.strip())
        else date.today().strftime("%Y-%m")
    )
    start_date, end_date = _month_bounds(target_month)

    goals = list(
        db.scalars(
            select(FinancialGoalModel)
            .where(FinancialGoalModel.user_id == user_id)
            .order_by(FinancialGoalModel.deadline.asc())
        ).all()
    )
    budgets = list(
        db.scalars(
            select(BudgetModel).where(
                BudgetModel.user_id == user_id,
                BudgetModel.month_year == target_month,
            )
        ).all()
    )
    categories = {
        c.id: c.name
        for c in db.scalars(
            select(CategoryModel).where(
                or_(CategoryModel.user_id.is_(None), CategoryModel.user_id == user_id)
            )
        ).all()
    }

    spent_rows = db.execute(
        select(
            TransactionModel.category_id,
            func.coalesce(func.sum(TransactionModel.amount), 0),
        )
        .where(
            TransactionModel.user_id == user_id,
            TransactionModel.transaction_type == TransactionType.EXPENSE,
            TransactionModel.transaction_date >= start_date,
            TransactionModel.transaction_date <= end_date,
            TransactionModel.category_id.is_not(None),
        )
        .group_by(TransactionModel.category_id)
    ).all()
    spent_by_cat = {cat_id: _q2(Decimal(total or 0)) for cat_id, total in spent_rows}

    budget_items = []
    for b in budgets:
        spent = spent_by_cat.get(b.category_id, Decimal("0.00"))
        remaining = _q2(b.limit_amount - spent)
        pct = (
            _q2((spent / b.limit_amount) * Decimal(100))
            if b.limit_amount > 0
            else Decimal("0.00")
        )
        b_status = (
            "exceeded"
            if pct >= Decimal("100.00")
            else ("warning" if pct >= Decimal("80.00") else "ok")
        )
        budget_items.append(
            {
                "category": categories.get(b.category_id, "Sin categoría"),
                "limit": str(_q2(b.limit_amount)),
                "spent": str(spent),
                "remaining": str(remaining),
                "pct_used": str(pct),
                "status": b_status,
            }
        )

    return {
        "budgets_month": target_month,
        "budgets": budget_items,
        "goals": [
            {
                "name": g.name,
                "current": str(_q2(g.current_amount)),
                "target": str(_q2(g.target_amount)),
                "pct": str(
                    min(_q2((g.current_amount / g.target_amount) * Decimal(100)), Decimal("100.00"))
                    if g.target_amount > 0
                    else Decimal("0.00")
                ),
                "priority": g.priority,
                "status": g.status,
                "deadline": str(g.deadline),
            }
            for g in goals
        ],
    }


CHAT_TOOLS: list[dict[str, Any]] = [
    {
        "type": "function",
        "function": {
            "name": "get_accounts_and_cards",
            "description": (
                "Obtiene el saldo total y el detalle de cada banco, cuenta activa (con saldo) "
                "y tarjeta (con cupo) del usuario."
            ),
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_financial_summary",
            "description": (
                "Obtiene ingresos, gastos, flujo neto, top categorías de gasto para un mes (YYYY-MM) "
                "o todo el historial ('all'), además del promedio mensual y tendencia de los últimos meses."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "month_year": {
                        "type": "string",
                        "description": "Mes en formato YYYY-MM o 'all' para todo el historial. Si se omite usa el mes actual.",
                    },
                    "months_back": {
                        "type": "integer",
                        "description": "Cantidad de meses recientes para la tendencia y promedio (1 a 12, por defecto 6).",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_transactions",
            "description": (
                "Busca movimientos del usuario con filtros opcionales (texto/comercio, mes YYYY-MM, "
                "tipo income/expense, categoría) y devuelve conteo total, suma exacta y hasta 15 movimientos."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "Texto parcial a buscar en descripción o notas (ej. 'uber', 'supermaxi').",
                    },
                    "month_year": {
                        "type": "string",
                        "description": "Mes opcional en formato YYYY-MM.",
                    },
                    "transaction_type": {
                        "type": "string",
                        "enum": ["income", "expense"],
                        "description": "Filtrar solo ingresos ('income') o solo gastos ('expense').",
                    },
                    "category_name": {
                        "type": "string",
                        "description": "Nombre parcial de categoría (ej. 'Alimentación', 'Transporte').",
                    },
                    "sort_by": {
                        "type": "string",
                        "enum": ["date", "amount"],
                        "description": "'date' para más recientes o 'amount' para montos más altos.",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Máximo de filas a devolver (1 a 15, por defecto 10).",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_goals_and_budgets",
            "description": (
                "Obtiene las metas financieras activas y los presupuestos del mes indicado "
                "(con nombre de categoría, límite, gastado, restante y estado)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "month_year": {
                        "type": "string",
                        "description": "Mes opcional en formato YYYY-MM para los presupuestos. Si se omite usa el mes actual.",
                    }
                },
            },
        },
    },
]


@router.post("/chat", response_model=ChatResponse)
def chat_assistant(
    payload: ChatRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
) -> ChatResponse:
    # 1. Validar longitud antes de descontar cuota
    if len(payload.message.strip()) > settings.ai_chat_max_chars:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"El mensaje excede el máximo de {settings.ai_chat_max_chars} caracteres.",
        )

    # 2. Validar y descontar 1 petición de la cuota diaria
    quota = consume_ai_quota(db, str(current_user.id), current_user.ai_unlimited)

    def execute_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
        if name == "get_accounts_and_cards":
            return _tool_get_accounts_and_cards(db, current_user.id)

        if name == "get_financial_summary":
            return _tool_get_financial_summary(
                db,
                current_user.id,
                month_year=args.get("month_year"),
                months_back=args.get("months_back", 6),
            )

        if name == "search_transactions":
            return _tool_search_transactions(
                db,
                current_user.id,
                query=args.get("query"),
                month_year=args.get("month_year"),
                transaction_type=args.get("transaction_type"),
                category_name=args.get("category_name"),
                sort_by=args.get("sort_by", "date"),
                limit=args.get("limit", 10),
            )

        if name == "get_goals_and_budgets":
            return _tool_get_goals_and_budgets(
                db,
                current_user.id,
                month_year=args.get("month_year"),
            )

        return {"error": f"Tool desconocida: {name}"}

    history_dicts = [
        {"role": item.role, "content": item.content} for item in payload.history
    ]

    reply, tools_used = ai_provider.chat_with_tools(
        user_message=payload.message,
        tools=CHAT_TOOLS,
        tool_executor=execute_tool,
        history=history_dicts,
        today=date.today(),
    )
    return ChatResponse(
        reply=reply,
        tools_used=tools_used,
        remaining_today=quota["remaining"],
        daily_limit=quota["limit"],
    )
