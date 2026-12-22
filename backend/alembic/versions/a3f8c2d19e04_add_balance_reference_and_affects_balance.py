"""add balance_as_of_date to financial_accounts and affects_balance to transactions

Revision ID: a3f8c2d19e04
Revises: 9e4b2c71a803
Create Date: 2026-12-10 23:40:00.000000

"""
from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a3f8c2d19e04"
down_revision: str | Sequence[str] | None = "9e4b2c71a803"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        "financial_accounts",
        sa.Column("balance_as_of_date", sa.Date(), nullable=True),
    )
    op.add_column(
        "transactions",
        sa.Column(
            "affects_balance",
            sa.Boolean(),
            server_default=sa.text("true"),
            nullable=False,
        ),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("transactions", "affects_balance")
    op.drop_column("financial_accounts", "balance_as_of_date")
