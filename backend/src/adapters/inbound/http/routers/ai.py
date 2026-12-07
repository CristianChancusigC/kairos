import calendar
import uuid
from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from src.adapters.inbound.http.auth import get_current_user
from src.adapters.outbound.ai.provider_adapter import get_ai_provider
from src.adapters.outbound.ai.rate_limiter import consume_ai_quota, get_ai_quota_status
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
from src.config import settings
from src.domain.enums import TransactionType
from src.ports.ai_provider import AIProviderPort

router = APIRouter(prefix="/ai", tags=["AI"])


class AutoCategorizeResponse(BaseModel):
    processed: int
    categorized: int
    uncategorized: int


@router.post("/categorize", response_model=AutoCategorizeResponse)
def auto_categorize_transactions(
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
    limit: int = 50,
) -> AutoCategorizeResponse:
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

    pending_txs = list(
        db.scalars(
            select(TransactionModel)
            .where(
                TransactionModel.user_id == current_user.id,
                TransactionModel.category_id.is_(None),
            )
            .limit(limit)
        ).all()
    )
    if not pending_txs:
        return AutoCategorizeResponse(processed=0, categorized=0, uncategorized=0)

    cat_by_name = {c.name: c.id for c in categories}
    batch_input = [{"id": str(tx.id), "description": tx.description} for tx in pending_txs]

    assignments = ai_provider.categorize_batch(
        transactions=batch_input,
        categories=list(cat_by_name.keys()),
    )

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
    )

def _q2(value: Decimal) -> Decimal:
    return value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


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


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=1000)


class ChatResponse(BaseModel):
    reply: str
    tools_used: list[str]
    remaining_today: int | None = None
    daily_limit: int | None = None


def _compute_monthly_snapshot(
    db: Session,
    user_id: uuid.UUID,
    month_year: str | None = None,
) -> dict[str, Any]:
    today = date.today()
    target_month = month_year or today.strftime("%Y-%m")
    year, month = map(int, target_month.split("-"))
    days_in_month = calendar.monthrange(year, month)[1]
    start_date = date(year, month, 1)
    end_date = date(year, month, days_in_month)

    total_balance = Decimal(
        db.scalar(
            select(func.coalesce(func.sum(FinancialAccountModel.current_balance), 0)).where(
                FinancialAccountModel.user_id == user_id,
                FinancialAccountModel.is_active.is_(True),
            )
        )
        or 0
    )

    txs = list(
        db.scalars(
            select(TransactionModel).where(
                TransactionModel.user_id == user_id,
                TransactionModel.transaction_date >= start_date,
                TransactionModel.transaction_date <= end_date,
                TransactionModel.transaction_type.in_([TransactionType.INCOME, TransactionType.EXPENSE]),
            )
        ).all()
    )
    income = sum(
        (t.amount for t in txs if t.transaction_type == TransactionType.INCOME),
        Decimal("0.00"),
    )
    expenses = sum(
        (t.amount for t in txs if t.transaction_type == TransactionType.EXPENSE),
        Decimal("0.00"),
    )

    return {
        "month_year": target_month,
        "total_accounts_balance": str(_q2(total_balance)),
        "monthly_income": str(_q2(income)),
        "monthly_expenses": str(_q2(expenses)),
        "net_cash_flow": str(_q2(income - expenses)),
    }


@router.post("/simulate-purchase", response_model=PurchaseSimulationResponse)
def simulate_purchase(
    payload: PurchaseSimulationRequest,
    current_user: Annotated[UserModel, Depends(get_current_user)],
    db: Annotated[Session, Depends(get_db)],
    ai_provider: Annotated[AIProviderPort, Depends(get_ai_provider)],
) -> PurchaseSimulationResponse:
    snapshot = _compute_monthly_snapshot(db, current_user.id, payload.month_year)

    total_balance = Decimal(snapshot["total_accounts_balance"])
    net_flow = Decimal(snapshot["net_cash_flow"])
    monthly_impact = _q2(payload.amount / Decimal(payload.installments))
    balance_after = _q2(total_balance - monthly_impact)
    projected_net = _q2(net_flow - monthly_impact)

    if balance_after < 0 or projected_net < 0:
        risk: Literal["low", "medium", "high"] = "high"
    elif total_balance > 0 and (monthly_impact / total_balance) > Decimal("0.25"):
        risk = "medium"
    else:
        risk = "low"

    context = {
        "item_name": payload.item_name,
        "total_amount": str(_q2(payload.amount)),
        "installments": payload.installments,
        "monthly_impact": str(monthly_impact),
        "current_total_balance": str(total_balance),
        "balance_after_first_payment": str(balance_after),
        "current_net_cash_flow": str(net_flow),
        "projected_net_cash_flow": str(projected_net),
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
    
    tools = [
        {
            "type": "function",
            "function": {
                "name": "get_monthly_summary",
                "description": "Obtiene saldo total en cuentas, ingresos, gastos y flujo neto de un mes (YYYY-MM).",
                "parameters": {
                    "type": "object",
                    "properties": {
                        "month_year": {
                            "type": "string",
                            "description": "Mes opcional en formato YYYY-MM. Si se omite usa el mes actual.",
                        }
                    },
                },
            },
        },
        {
            "type": "function",
            "function": {
                "name": "get_goals_and_budgets",
                "description": "Obtiene los objetivos financieros activos y los presupuestos configurados del usuario.",
                "parameters": {"type": "object", "properties": {}},
            },
        },
    ]

    def execute_tool(name: str, args: dict[str, Any]) -> dict[str, Any]:
        if name == "get_monthly_summary":
            return _compute_monthly_snapshot(db, current_user.id, args.get("month_year"))

        if name == "get_goals_and_budgets":
            goals = list(
                db.scalars(
                    select(FinancialGoalModel).where(FinancialGoalModel.user_id == current_user.id)
                ).all()
            )
            budgets = list(
                db.scalars(
                    select(BudgetModel).where(BudgetModel.user_id == current_user.id)
                ).all()
            )
            return {
                "goals": [
                    {
                        "name": g.name,
                        "current": str(g.current_amount),
                        "target": str(g.target_amount),
                        "priority": g.priority,
                        "deadline": str(g.deadline),
                    }
                    for g in goals
                ],
                "budgets": [
                    {
                        "month_year": b.month_year,
                        "limit_amount": str(b.limit_amount),
                    }
                    for b in budgets
                ],
            }

        return {"error": f"Tool desconocida: {name}"}

    reply, tools_used = ai_provider.chat_with_tools(
        user_message=payload.message,
        tools=tools,
        tool_executor=execute_tool,
    )
    return ChatResponse(
        reply=reply,
        tools_used=tools_used,
        remaining_today=quota["remaining"],
        daily_limit=quota["limit"],
    )