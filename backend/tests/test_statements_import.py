import uuid
from datetime import UTC, date, datetime
from decimal import Decimal
from types import SimpleNamespace

from src.adapters.inbound.http.routers.statements import import_statement
from src.adapters.inbound.http.schemas.statements import (
    StatementImportCreate,
    StatementTransactionItem,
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
    assert res.status == "completed"
    assert account.current_balance == Decimal("557.50")
