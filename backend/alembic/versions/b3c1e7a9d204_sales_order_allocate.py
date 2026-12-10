"""sales_order.allocate: Allocate from stock gets its own permission

It rode on sales_order.edit, so the Roles page had no Allocate box. Backfilled
onto every Role and direct User grant holding sales_order.edit so nobody loses
the button until an admin narrows it.

Revision ID: b3c1e7a9d204
Revises: 4a17a0e30e1f
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'b3c1e7a9d204'
down_revision = '4a17a0e30e1f'
branch_labels = None
depends_on = None

CODE = "sales_order.allocate"


def upgrade():
    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": CODE}).first():
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, :code, :description)"),
            {"id": str(uuid.uuid4()), "code": CODE, "description": "Allocate Sales Orders from Stock"},
        )
    for table, owner in (("role_permissions", "role_id"), ("user_permissions", "user_id")):
        conn.execute(
            sa.text(f"""
                INSERT INTO {table} ({owner}, permission_id)
                SELECT DISTINCT t.{owner}, np.id
                  FROM {table} t
                  JOIN permissions op ON op.id = t.permission_id AND op.code = 'sales_order.edit'
                  JOIN permissions np ON np.code = :code
                ON CONFLICT DO NOTHING
            """),
            {"code": CODE},
        )


def downgrade():
    # The grant is left in place: inert once the route checks sales_order.edit again.
    pass
