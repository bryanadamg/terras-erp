"""packing_order.close: closing (and reopening a closed) packing order gets its own permission

Closing sat under packing_order.edit, so the Roles page had no "Close Order" box
to give a supervisor who should not edit the order itself. Backfilled from every
Role and direct User grant of packing_order.edit, so nobody loses the button
until an admin narrows it.

Revision ID: a4c8e1f2b375
Revises: f3a7d2b9c461
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'a4c8e1f2b375'
down_revision = 'f3a7d2b9c461'
branch_labels = None
depends_on = None

CODE, DESCRIPTION, SOURCES = "packing_order.close", "Close Packing Orders", ("packing_order.edit",)


def upgrade():
    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": CODE}).first():
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, :code, :description)"),
            {"id": str(uuid.uuid4()), "code": CODE, "description": DESCRIPTION},
        )
    conn.execute(
        sa.text("UPDATE permissions SET description = 'Edit Packing Orders' WHERE code = 'packing_order.edit'")
    )
    for table, owner in (("role_permissions", "role_id"), ("user_permissions", "user_id")):
        conn.execute(
            sa.text(f"""
                INSERT INTO {table} ({owner}, permission_id)
                SELECT DISTINCT t.{owner}, np.id
                  FROM {table} t
                  JOIN permissions op ON op.id = t.permission_id AND op.code = ANY(:sources)
                  JOIN permissions np ON np.code = :code
                ON CONFLICT DO NOTHING
            """),
            {"code": CODE, "sources": list(SOURCES)},
        )


def downgrade():
    # The grants are left in place: inert once closing checks packing_order.edit again.
    pass
