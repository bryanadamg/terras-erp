"""dedicated Dyeing Monitor start/stop permissions

The Dyeing Monitor's Start / Colour-matching / Complete stamps were gated by
`work_order.log`, so a role could not be allowed to run the vessel clock without
also logging any work order. Adds `dyeing_monitor.start` / `dyeing_monitor.stop`
(as the Weaving Monitor already has) and backfills both onto every Role and direct
User grant holding `work_order.log`, so nobody loses the buttons until an admin
narrows them.

Revision ID: e5b7c9d1f3a2
Revises: d4e8a1c2b937
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'e5b7c9d1f3a2'
down_revision = 'd4e8a1c2b937'
branch_labels = None
depends_on = None

NEW_PERMISSIONS = [
    ("dyeing_monitor.start", "Start Dyeing Batches"),
    ("dyeing_monitor.stop", "Stop Dyeing Batches"),
]
NEW_CODES = [c for c, _ in NEW_PERMISSIONS]


def upgrade():
    conn = op.get_bind()
    for code, description in NEW_PERMISSIONS:
        if conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": code}).first():
            continue
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, :code, :description)"),
            {"id": str(uuid.uuid4()), "code": code, "description": description},
        )

    for table, owner in (("role_permissions", "role_id"), ("user_permissions", "user_id")):
        conn.execute(
            sa.text(f"""
                INSERT INTO {table} ({owner}, permission_id)
                SELECT DISTINCT t.{owner}, np.id
                  FROM {table} t
                  JOIN permissions op ON op.id = t.permission_id AND op.code = 'work_order.log'
                  JOIN permissions np ON np.code = ANY(:new_codes)
                ON CONFLICT DO NOTHING
            """),
            {"new_codes": NEW_CODES},
        )


def downgrade():
    # Grants are left in place: inert once the routes check work_order.log again.
    pass
