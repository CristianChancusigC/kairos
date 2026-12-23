from datetime import date
from decimal import Decimal
from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from src.adapters.inbound.http.routers import ai as ai_router
from src.adapters.inbound.http.routers.ai import (
    AutoCategorizeRequest,
    PurchaseSimulationRequest,
    StatementAIParseRequest,
    _evaluate_purchase_risk,
    _months_diff,
    auto_categorize_transactions,
    parse_statement_with_ai,
    simulate_purchase,
)
from src.adapters.outbound.ai.provider_adapter import OpenAICompatibleAIAdapter


def test_months_diff_across_years():
    assert _months_diff("2026-12", "2026-12") == 0
    assert _months_diff("2026-12", "2027-01") == 1
    assert _months_diff("2026-12", "2027-03") == 3
    assert _months_diff("2026-12", "2026-11") == -1


def test_small_purchase_is_low_risk_even_with_negative_monthly_net():
    risk = _evaluate_purchase_risk(
        total_amount=Decimal("1.00"),
        monthly_impact=Decimal("1.00"),
        total_balance=Decimal("1924.47"),
        reference_income=Decimal("410.00"),
        reference_net_flow=Decimal("-381.90"),
    )
    assert risk == "low"


def test_purchase_within_surplus_and_balance_is_low_risk():
    risk = _evaluate_purchase_risk(
        total_amount=Decimal("500.00"),
        monthly_impact=Decimal("83.33"),
        total_balance=Decimal("2000.00"),
        reference_income=Decimal("1500.00"),
        reference_net_flow=Decimal("300.00"),
    )
    assert risk == "low"


def test_moderate_purchase_consuming_over_20pct_balance_is_medium_risk():
    risk = _evaluate_purchase_risk(
        total_amount=Decimal("500.00"),
        monthly_impact=Decimal("500.00"),
        total_balance=Decimal("2000.00"),
        reference_income=Decimal("1600.00"),
        reference_net_flow=Decimal("200.00"),
    )
    assert risk == "medium"


def test_purchase_exceeding_balance_is_high_risk():
    risk = _evaluate_purchase_risk(
        total_amount=Decimal("2500.00"),
        monthly_impact=Decimal("2500.00"),
        total_balance=Decimal("1924.47"),
        reference_income=Decimal("1500.00"),
        reference_net_flow=Decimal("300.00"),
    )
    assert risk == "high"


def test_installment_exceeding_35pct_of_income_is_high_risk():
    risk = _evaluate_purchase_risk(
        total_amount=Decimal("1800.00"),
        monthly_impact=Decimal("600.00"),
        total_balance=Decimal("3000.00"),
        reference_income=Decimal("1200.00"),
        reference_net_flow=Decimal("400.00"),
    )
    assert risk == "high"


def test_parse_statement_with_ai_filters_invalid_rows_and_infers_period():
    class StubAI:
        def parse_statement_lines(self, file_name, sanitized_lines):
            return {
                "statement_period": "invalido",
                "transactions": [
                    {
                        "transaction_date": "2026-11-05",
                        "description": "  SUPERMAXI   NORTE ",
                        "amount": "42.5",
                        "transaction_type": "expense",
                        "reference_number": "REF-1",
                    },
                    {
                        "transaction_date": "2026-11-06",
                        "description": "NOMINA",
                        "amount": 1200,
                        "transaction_type": "income",
                    },
                    {
                        "transaction_date": "fecha-mala",
                        "description": "Descartar fecha",
                        "amount": "10.00",
                        "transaction_type": "expense",
                    },
                    {
                        "transaction_date": "2026-02-30",
                        "description": "Descartar fecha imposible",
                        "amount": "15.00",
                        "transaction_type": "expense",
                    },
                    {
                        "transaction_date": "2026-11-07",
                        "description": "Descartar cero",
                        "amount": "0",
                        "transaction_type": "expense",
                    },
                ],
            }

    res = parse_statement_with_ai(
        payload=StatementAIParseRequest(
            file_name="estado.pdf",
            sanitized_lines=["2026-11-05 SUPERMAXI NORTE 42.50"],
        ),
        _current_user=SimpleNamespace(id="u1"),
        ai_provider=StubAI(),
    )

    assert res.statement_period == "2026-11"
    assert len(res.transactions) == 2
    assert res.transactions[0].description == "SUPERMAXI NORTE"
    assert res.transactions[0].amount == Decimal("42.50")
    assert res.transactions[0].transaction_type == "expense"
    assert res.transactions[1].transaction_type == "income"
    assert res.transactions[1].amount == Decimal("1200.00")


def test_categorize_batch_chunks_and_maps_short_indices_safely():
    calls = []

    class _FakeCompletions:
        def create(self, **kwargs):
            calls.append(kwargs)
            content = '{"assignments": {"0": "Alimentación", "1": "transporte"}}'
            return SimpleNamespace(
                choices=[SimpleNamespace(message=SimpleNamespace(content=content))]
            )

    fake_client = SimpleNamespace(chat=SimpleNamespace(completions=_FakeCompletions()))
    adapter = OpenAICompatibleAIAdapter(client=fake_client, model="gpt-4.1-mini")

    # 27 elementos -> 2 sub-lotes (25 + 2)
    txs = [{"id": f"uuid-{i}", "description": f"Compra {i}"} for i in range(27)]
    out = adapter.categorize_batch(txs, ["Alimentación", "Transporte"])

    assert len(calls) == 2
    assert calls[0]["max_tokens"] == 1500
    assert out["uuid-0"] == "Alimentación"
    assert out["uuid-1"] == "Transporte"
    assert out["uuid-25"] == "Alimentación"
    assert out["uuid-26"] == "Transporte"


def test_auto_categorize_rejects_inverted_date_range():
    with pytest.raises(HTTPException) as exc:
        auto_categorize_transactions(
            current_user=SimpleNamespace(id="u1"),
            db=SimpleNamespace(),
            ai_provider=SimpleNamespace(),
            payload=AutoCategorizeRequest(
                start_date=date(2026, 12, 20),
                end_date=date(2026, 12, 1),
            ),
        )
    assert exc.value.status_code == 400


def test_simulate_purchase_consumes_ai_quota(monkeypatch):
    consumed = []

    def fake_consume(db, user_id, unlimited):
        consumed.append((user_id, unlimited))
        return {"enabled": True, "unlimited": False, "limit": 5, "remaining": 4}

    monkeypatch.setattr(ai_router, "consume_ai_quota", fake_consume)
    monkeypatch.setattr(
        ai_router,
        "_compute_simulation_baseline",
        lambda db, uid: {
            "total_balance": Decimal("1500.00"),
            "reference_income": Decimal("1200.00"),
            "reference_expenses": Decimal("800.00"),
            "reference_net_flow": Decimal("400.00"),
            "reference_basis": "Promedio últimos 3 meses",
            "months_analyzed": 3,
            "current_month": "2026-12",
            "current_month_income": Decimal("0.00"),
            "current_month_expenses": Decimal("0.00"),
        },
    )

    class StubAI:
        def advise_purchase(self, ctx):
            return "Compra viable."

    res = simulate_purchase(
        payload=PurchaseSimulationRequest(
            item_name="Celular", amount=Decimal("250.00"), installments=1, month_year="2026-12"
        ),
        current_user=SimpleNamespace(id="u1", ai_unlimited=False),
        db=SimpleNamespace(),
        ai_provider=StubAI(),
    )

    assert consumed == [("u1", False)]
    assert res.remaining_today == 4
    assert res.daily_limit == 5


def test_auto_categorize_consumes_ai_quota_only_when_pending_exist(monkeypatch):
    consumed = []

    def fake_consume(db, user_id, unlimited):
        consumed.append((user_id, unlimited))
        return {"enabled": True, "unlimited": False, "limit": 5, "remaining": 3}

    monkeypatch.setattr(ai_router, "consume_ai_quota", fake_consume)

    class _ScalarsResult:
        def __init__(self, rows):
            self._rows = rows

        def all(self):
            return self._rows

    cat = SimpleNamespace(id="cat-1", name="Alimentación")
    tx = SimpleNamespace(id="tx-1", description="Supermaxi", category_id=None)

    class FakeDB:
        def __init__(self, pending_count):
            self.pending_count = pending_count
            self.scalars_calls = 0
            self.committed = False

        def scalars(self, _stmt):
            self.scalars_calls += 1
            if self.scalars_calls == 1:
                return _ScalarsResult([cat])
            return _ScalarsResult([tx])

        def scalar(self, _stmt):
            return self.pending_count

        def commit(self):
            self.committed = True

    class StubAI:
        def categorize_batch(self, transactions, categories):
            return {"tx-1": "Alimentación"}

    # Sin pendientes -> NO consume cuota
    res_empty = auto_categorize_transactions(
        current_user=SimpleNamespace(id="u1", ai_unlimited=False),
        db=FakeDB(pending_count=0),
        ai_provider=StubAI(),
        payload=AutoCategorizeRequest(),
    )
    assert res_empty.processed == 0
    assert consumed == []

    # Con pendientes -> SÍ consume cuota y devuelve remaining_today / daily_limit
    db_with_tx = FakeDB(pending_count=1)
    res_ok = auto_categorize_transactions(
        current_user=SimpleNamespace(id="u1", ai_unlimited=False),
        db=db_with_tx,
        ai_provider=StubAI(),
        payload=AutoCategorizeRequest(),
    )
    assert consumed == [("u1", False)]
    assert res_ok.categorized == 1
    assert res_ok.remaining_today == 3
    assert res_ok.daily_limit == 5
    assert db_with_tx.committed is True
