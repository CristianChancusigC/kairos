"""add ai_unlimited flag to users

Revision ID: 7c1d9a4e5b20
Revises: 32b2f8082b86
Create Date: 2026-12-06 23:20:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = '7c1d9a4e5b20'
down_revision: Union[str, Sequence[str], None] = '32b2f8082b86'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column(
        'users',
        sa.Column('ai_unlimited', sa.Boolean(), server_default=sa.text('false'), nullable=False),
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column('users', 'ai_unlimited')
