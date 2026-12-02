"""dedicated Dyeing Orders / Setting Orders action permissions

Bath setup, chemicals, the vessel rate, the QC shade result and the setting
start/complete were all gated by `work_order.log`, so none of them could be
granted on its own on the Roles page (the same problem the Dyeing Monitor's
Start/Stop had). Adds dye_order.edit / dye_order.record_shade and
setting_order.edit / .start / .stop, backfilled onto every Role and direct User
grant holding `work_order.log` so nobody loses a button until an admin narrows it.

Revision ID: a7d9e1f3b5c4
Revises: f6c8d0e2a4b3
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'a7d9e1f3b5c4'
down_revision = 'f6c8d0e2a4b3'
branch_labels = None
depends_on = None

NEW_PERMISSIONS = [
    ("dye_order.edit", "Set Up Dye Baths & Record Chemicals"),
    ("dye_order.record_shade", "Record Dye Shade Results"),
    ("setting_order.edit", "Set Up Setting Runs"),
    ("setting_order.start", "Start Setting Runs"),
    ("setting_order.stop", "Complete Setting Runs"),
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
