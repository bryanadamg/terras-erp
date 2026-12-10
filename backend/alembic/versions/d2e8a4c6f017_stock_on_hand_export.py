"""stock_on_hand.export: Stock On Hand's Excel export gets its own permission

The export was open to anyone who could view the grid, so the Roles page had no
Export Excel box for Stock In Hand. Backfilled onto every Role and direct User
grant holding stock_on_hand.view, so nobody loses the button until an admin narrows it.

Revision ID: d2e8a4c6f017
Revises: c7d4f2a8e915
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'd2e8a4c6f017'
down_revision = 'c7d4f2a8e915'
branch_labels = None
depends_on = None

CODE = "stock_on_hand.export"


def upgrade():
    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": CODE}).first():
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, :code, :description)"),
            {"id": str(uuid.uuid4()), "code": CODE, "description": "Export Stock On Hand Excel"},
        )
    for table, owner in (("role_permissions", "role_id"), ("user_permissions", "user_id")):
        conn.execute(
            sa.text(f"""
                INSERT INTO {table} ({owner}, permission_id)
                SELECT DISTINCT t.{owner}, np.id
                  FROM {table} t
                  JOIN permissions op ON op.id = t.permission_id AND op.code = 'stock_on_hand.view'
                  JOIN permissions np ON np.code = :code
                ON CONFLICT DO NOTHING
            """),
            {"code": CODE},
        )


def downgrade():
    # The grant is left in place: inert once the route checks stock_on_hand.view again.
    pass
