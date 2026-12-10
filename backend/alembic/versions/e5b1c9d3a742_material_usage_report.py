"""material_usage.view / material_usage.export: the new Material Usage report

Granted to every Role and direct User grant holding the matching Booking Stock
code, since it reads the same stock-vs-demand picture.

Revision ID: e5b1c9d3a742
Revises: d2e8a4c6f017
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'e5b1c9d3a742'
down_revision = 'd2e8a4c6f017'
branch_labels = None
depends_on = None

# new code -> (description, the code whose holders get it)
GRANTS = {
    "material_usage.view": ("View Material Usage Report", "booking_stock.view"),
    "material_usage.export": ("Export Material Usage Excel", "booking_stock.export"),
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
    # The grants are left in place: inert once the routes are gone.
    pass
