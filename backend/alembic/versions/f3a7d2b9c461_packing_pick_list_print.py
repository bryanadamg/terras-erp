"""packing_order.print_card / print_label, pick_list.print: their prints get their own permissions

Like the Surat Jalan (shipment.print), the Kartu Packing, carton labels and Kartu
Picking printed for anyone who could open the order, so the Roles page had no box
for them. Backfilled from every code that could print before, on every Role and
direct User grant, so nobody loses a button until an admin narrows it.

Revision ID: f3a7d2b9c461
Revises: e5b1c9d3a742
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'f3a7d2b9c461'
down_revision = 'e5b1c9d3a742'
branch_labels = None
depends_on = None

_PACKING = ("packing_order.view", "packing_order.log", "packing_order.edit")
# new code -> (description, the codes whose holders get it)
GRANTS = {
    "packing_order.print_card": ("Print Kartu Packing", _PACKING),
    "packing_order.print_label": ("Print Carton Labels", _PACKING),
    "pick_list.print": ("Print Kartu Picking", ("pick_list.view",)),
}


def upgrade():
    conn = op.get_bind()
    for code, (description, sources) in GRANTS.items():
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
                      JOIN permissions op ON op.id = t.permission_id AND op.code = ANY(:sources)
                      JOIN permissions np ON np.code = :code
                    ON CONFLICT DO NOTHING
                """),
                {"code": code, "sources": list(sources)},
            )


def downgrade():
    # The grants are left in place: inert once the routes check their old codes again.
    pass
