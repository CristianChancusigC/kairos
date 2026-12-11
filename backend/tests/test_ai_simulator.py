from decimal import Decimal
from types import SimpleNamespace

from src.adapters.inbound.http.routers.ai import (
    StatementAIParseRequest,
    _evaluate_purchase_risk,
    _months_diff,
    parse_statement_with_ai,
)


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
