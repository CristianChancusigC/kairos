import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace

from src.adapters.inbound.http.routers.dashboard import get_dashboard_cashflow
from src.adapters.inbound.http.routers.statements import import_statement
from src.adapters.inbound.http.routers.transactions import _revert_balance
from src.adapters.inbound.http.schemas.statements import (
    StatementImportCreate,
    StatementTransactionItem,
)
from src.adapters.outbound.persistence.reconciliation import (
    enrich_transaction_from_pdf,
    is_generic_gloss,
)


class _FakeScalars:
    def __init__(self, items):
        self._items = items

    def all(self):
        return list(self._items)


class _FakeDB:
    def __init__(self, account):
        self.account = account
        self.added = []
        self._scalar_calls = 0

    def scalar(self, _stmt):
        self._scalar_calls += 1
        # 1a llamada: existing_import (None); 2a llamada: account
        if self._scalar_calls == 1:
            return None
        return self.account

    def scalars(self, _stmt):
        # Huellas existentes y posibles candidatos de Gmail vacíos
        return _FakeScalars([])

    def add(self, obj):
        if getattr(obj, "id", None) is None:
            obj.id = uuid.uuid4()
        self.added.append(obj)

    def flush(self):
        pass

    def commit(self):
        pass

    def refresh(self, obj):
        if getattr(obj, "imported_at", None) is None:
            obj.imported_at = datetime.now(UTC)


def test_import_statement_handles_literal_transaction_types_and_updates_balance():
    user = SimpleNamespace(id=uuid.uuid4())
    account = SimpleNamespace(id=uuid.uuid4(), current_balance=Decimal("500.00"))
    db = _FakeDB(account)

    payload = StatementImportCreate(
        account_id=account.id,
        card_id=None,
        file_hash="a" * 64,
        statement_period="2026-11",
        transactions=[
            StatementTransactionItem(
                transaction_date=date(2026, 11, 5),
                description="SUPERMAXI",
                amount=Decimal("42.50"),
                transaction_type="expense",
            ),
            StatementTransactionItem(
                transaction_date=date(2026, 11, 6),
                description="NOMINA",
                amount=Decimal("100.00"),
                transaction_type="income",
            ),
        ],
    )

    res = import_statement(payload=payload, current_user=user, db=db)

    assert res.records_imported == 2
    assert res.records_skipped == 0
    assert res.balance_updated_count == 2
    assert res.historical_count == 0
    assert res.status == "completed"
    assert account.current_balance == Decimal("557.50")


def test_import_statement_auto_mode_respects_balance_as_of_date():
    user = SimpleNamespace(id=uuid.uuid4())
    account = SimpleNamespace(
        id=uuid.uuid4(),
        current_balance=Decimal("1000.00"),
        balance_as_of_date=date(2026, 12, 10),
    )
    db = _FakeDB(account)

    payload = StatementImportCreate(
        account_id=account.id,
        card_id=None,
        file_hash="b" * 64,
        statement_period="2026-12",
        balance_impact_mode="auto",
        transactions=[
            StatementTransactionItem(
                transaction_date=date(2026, 12, 5),
                description="HISTORIA ANTES DEL SALDO",
                amount=Decimal("200.00"),
                transaction_type="expense",
            ),
            StatementTransactionItem(
                transaction_date=date(2026, 12, 15),
                description="GASTO NUEVO",
                amount=Decimal("50.00"),
                transaction_type="expense",
            ),
        ],
    )

    res = import_statement(payload=payload, current_user=user, db=db)

    assert res.records_imported == 2
    assert res.historical_count == 1
    assert res.balance_updated_count == 1
    # Solo el gasto del 15/12 restó al saldo; el del 05/12 quedó en historial
    assert account.current_balance == Decimal("950.00")


def test_import_statement_none_and_all_modes_override_auto_and_delete_respects_flag():
    user = SimpleNamespace(id=uuid.uuid4())
    account = SimpleNamespace(
        id=uuid.uuid4(),
        current_balance=Decimal("1000.00"),
        balance_as_of_date=date(2026, 12, 10),
    )
    db = _FakeDB(account)

    # 'none' predomina incluso para fechas posteriores a balance_as_of_date
    res_none = import_statement(
        payload=StatementImportCreate(
            account_id=account.id,
            card_id=None,
            file_hash="c" * 64,
            statement_period="2026-12",
            balance_impact_mode="none",
            transactions=[
                StatementTransactionItem(
                    transaction_date=date(2026, 12, 20),
                    description="NO TOCAR SALDO",
                    amount=Decimal("100.00"),
                    transaction_type="expense",
                )
            ],
        ),
        current_user=user,
        db=db,
    )
    assert res_none.historical_count == 1
    assert res_none.balance_updated_count == 0
    assert account.current_balance == Decimal("1000.00")

    # Al eliminar un movimiento histórico (affects_balance=False), el saldo no se altera
    historical_tx = db.added[-1]
    assert historical_tx.affects_balance is False
    _revert_balance(db, user.id, historical_tx)
    assert account.current_balance == Decimal("1000.00")

    # 'all' predomina incluso para fechas anteriores a balance_as_of_date
    db_all = _FakeDB(account)
    res_all = import_statement(
        payload=StatementImportCreate(
            account_id=account.id,
            card_id=None,
            file_hash="d" * 64,
            statement_period="2026-01",
            balance_impact_mode="all",
            transactions=[
                StatementTransactionItem(
                    transaction_date=date(2026, 1, 5),
                    description="FORZAR SALDO",
                    amount=Decimal("100.00"),
                    transaction_type="expense",
                )
            ],
        ),
        current_user=user,
        db=db_all,
    )
    assert res_all.balance_updated_count == 1
    assert account.current_balance == Decimal("900.00")


def test_dashboard_cashflow_all_and_specific_month():
    class _FakeCashflowDB:
        def __init__(self, rows):
            self._rows = rows

        def execute(self, _stmt):
            class _Res:
                def __init__(self, rows):
                    self._rows = rows

                def all(self):
                    return list(self._rows)

            return _Res(self._rows)

    user = SimpleNamespace(id=uuid.uuid4())
    rows = [
        (date(2026, 1, 10), "income", Decimal("1200.00")),
        (date(2026, 1, 15), "expense", Decimal("300.50")),
        (date(2026, 3, 2), "expense", Decimal("150.00")),
    ]
    res = get_dashboard_cashflow(
        current_user=user,
        db=_FakeCashflowDB(rows),
        period="ALL",
        month_year="all",
        bank_id=None,
        account_id=None,
    )
    assert res.has_data is True
    assert res.mode == "monthly_bars"
    assert res.labels == ["ene 26", "feb 26", "mar 26"]
    assert res.income == [1200.0, 0.0, 0.0]
    assert res.expense == [300.5, 0.0, 150.0]

    # En 30D con mes específico devuelve serie diaria acumulada (techo de ingresos vs gasto progresivo)
    res_cum = get_dashboard_cashflow(
        current_user=user,
        db=_FakeCashflowDB(
            [
                (date(2026, 1, 1), "income", Decimal("1000.00")),
                (date(2026, 1, 2), "expense", Decimal("50.00")),
                (date(2026, 1, 5), "expense", Decimal("150.00")),
            ]
        ),
        period="30D",
        month_year="2026-01",
        bank_id=None,
        account_id=None,
    )
    assert res_cum.mode == "cumulative"
    assert res_cum.has_data is True
    assert res_cum.income[0] == 1000.0
    assert res_cum.income[-1] == 1000.0
    assert res_cum.expense[0] == 0.0
    assert res_cum.expense[1] == 50.0
    assert res_cum.expense[-1] == 200.0


def test_enrich_transaction_from_pdf_preserves_specific_email_description():
    tx = SimpleNamespace(
        import_id=None,
        reference_number=None,
        account_id=None,
        card_id=None,
        description="Huevos",
        notes=None,
    )
    acc_id = uuid.uuid4()
    was_unassigned = enrich_transaction_from_pdf(
        tx,
        import_id=uuid.uuid4(),
        pdf_description="TRANSFERENCIA INTERNET",
        pdf_reference="107303674",
        account_id=acc_id,
        card_id=None,
    )
    assert was_unassigned is True
    assert tx.account_id == acc_id
    assert tx.description == "Huevos"
    assert tx.notes == "PDF: TRANSFERENCIA INTERNET"
    assert is_generic_gloss("TRANSFERENCIA INTERNET") is True
    assert is_generic_gloss("Huevos") is False


def test_import_statement_card_payment_needs_review_and_closing_discrepancy():
    user = SimpleNamespace(id=uuid.uuid4())
    account = SimpleNamespace(
        id=uuid.uuid4(),
        current_balance=Decimal("1000.00"),
        balance_as_of_date=date(2026, 11, 1),
    )
    db = _FakeDB(account)

    res = import_statement(
        payload=StatementImportCreate(
            account_id=account.id,
            card_id=None,
            file_hash="e" * 64,
            statement_period="2026-12",
            opening_balance=Decimal("1000.00"),
            closing_balance=Decimal("50.00"),
            balance_impact_mode="auto",
            transactions=[
                StatementTransactionItem(
                    transaction_date=date(2026, 11, 16),
                    description="40596127-VISA BP -5K-27413908855",
                    amount=Decimal("650.00"),
                    transaction_type="card_payment",
                    reference_number="78201612",
                ),
                StatementTransactionItem(
                    transaction_date=date(2026, 11, 17),
                    description="TRANSFERENCIA INTERNET",
                    amount=Decimal("300.00"),
                    transaction_type="expense",
                    reference_number="88011086",
                ),
            ],
        ),
        current_user=user,
        db=db,
    )

    assert res.records_imported == 2
    assert res.needs_review_count == 1
    assert account.current_balance == Decimal("50.00")
    assert res.pdf_closing_balance == Decimal("50.00")
    assert res.balance_discrepancy == Decimal("0.00")
