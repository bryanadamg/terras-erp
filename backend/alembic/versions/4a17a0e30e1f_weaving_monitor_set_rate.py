"""weaving_monitor.set_rate: the loom's target / lines / rate get a monitor permission

They were gated by work_order.edit, so a role granted Weaving Monitor rights never
saw them (the same gap the Dyeing Monitor's Set Rate had). Backfilled onto every
Role and direct User grant holding work_order.edit so nobody loses the buttons
until an admin narrows it.

Revision ID: 4a17a0e30e1f
Revises: d21a89fa0aa7
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = '4a17a0e30e1f'
down_revision = 'd21a89fa0aa7'
branch_labels = None
depends_on = None

CODE = "weaving_monitor.set_rate"


def upgrade():
    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": CODE}).first():
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, :code, :description)"),
            {"id": str(uuid.uuid4()), "code": CODE, "description": "Set Weaving Run Target, Lines & Rate"},
        )
    for table, owner in (("role_permissions", "role_id"), ("user_permissions", "user_id")):
        conn.execute(
            sa.text(f"""
                INSERT INTO {table} ({owner}, permission_id)
                SELECT DISTINCT t.{owner}, np.id
                  FROM {table} t
                  JOIN permissions op ON op.id = t.permission_id AND op.code = 'work_order.edit'
                  JOIN permissions np ON np.code = :code
                ON CONFLICT DO NOTHING
            """),
            {"code": CODE},
        )


def downgrade():
    # The grant is left in place: inert once the route checks work_order.edit again.
    pass
