"""dyeing_monitor.set_rate: the monitor's Set Rate gets its own permission

It was gated by dye_order.edit (bath setup), so a role granted Dyeing Monitor
view/start/stop never saw Set Rate. Backfilled onto every Role and direct User
grant holding dye_order.edit so nobody loses the button until an admin narrows it.

Revision ID: d21a89fa0aa7
Revises: e8b0d2f4a6c3
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'd21a89fa0aa7'
down_revision = 'e8b0d2f4a6c3'
branch_labels = None
depends_on = None

CODE = "dyeing_monitor.set_rate"


def upgrade():
    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": CODE}).first():
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, :code, :description)"),
            {"id": str(uuid.uuid4()), "code": CODE, "description": "Set Dyeing Batch Rate"},
        )
    for table, owner in (("role_permissions", "role_id"), ("user_permissions", "user_id")):
        conn.execute(
            sa.text(f"""
                INSERT INTO {table} ({owner}, permission_id)
                SELECT DISTINCT t.{owner}, np.id
                  FROM {table} t
                  JOIN permissions op ON op.id = t.permission_id AND op.code = 'dye_order.edit'
                  JOIN permissions np ON np.code = :code
                ON CONFLICT DO NOTHING
            """),
            {"code": CODE},
        )


def downgrade():
    # The grant is left in place: inert once the route checks dye_order.edit again.
    pass
