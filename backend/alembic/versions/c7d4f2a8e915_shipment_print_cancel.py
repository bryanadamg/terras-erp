"""shipment.print / shipment.cancel: the deck's Print Surat Jalan and Cancel get their own permissions

Printing was open to anyone with shipment.view and Cancel rode on shipment.edit,
so the Roles page had no box for either. Backfilled from those same codes on
every Role and direct User grant, so nobody loses a button until an admin narrows it.

Revision ID: c7d4f2a8e915
Revises: b3c1e7a9d204
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'c7d4f2a8e915'
down_revision = 'b3c1e7a9d204'
branch_labels = None
depends_on = None

# new code -> (description, the code whose holders get it)
GRANTS = {
    "shipment.print": ("Print Surat Jalan", "shipment.view"),
    "shipment.cancel": ("Cancel Shipments", "shipment.edit"),
}


def upgrade():
    conn = op.get_bind()
    for code, (description, source) in GRANTS.items():
        if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = :code"), {"code": code}).first():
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
                      JOIN permissions op ON op.id = t.permission_id AND op.code = :source
                      JOIN permissions np ON np.code = :code
                    ON CONFLICT DO NOTHING
                """),
                {"code": code, "source": source},
            )


def downgrade():
    # The grants are left in place: inert once the routes check their old codes again.
    pass
