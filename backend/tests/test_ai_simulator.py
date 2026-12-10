from decimal import Decimal

from src.adapters.inbound.http.routers.ai import _evaluate_purchase_risk, _months_diff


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
