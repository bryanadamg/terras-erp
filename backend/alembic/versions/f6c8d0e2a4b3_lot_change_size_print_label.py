"""dedicated Lot Management change-size and print-label permissions

Change Size rode on `lot.qc_reject` and Print Label had no gate beyond `lot.view`,
so neither could be granted or withheld on its own on the Roles page. Adds
`lot.change_size` (backfilled from `lot.qc_reject`) and `lot.print_label`
(backfilled from `lot.view`), so nobody loses either until an admin narrows it.

Revision ID: f6c8d0e2a4b3
Revises: e5b7c9d1f3a2
"""
import uuid
from alembic import op
import sqlalchemy as sa

revision = 'f6c8d0e2a4b3'
down_revision = 'e5b7c9d1f3a2'
branch_labels = None
depends_on = None

# new code, description, existing code whose holders get it
NEW_PERMISSIONS = [
    ("lot.change_size", "Change Lot Size", "lot.qc_reject"),
    ("lot.print_label", "Print Lot Labels", "lot.view"),
]


def upgrade():
    conn = op.get_bind()
    for code, description, source in NEW_PERMISSIONS:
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
                {"source": source, "code": code},
            )


def downgrade():
    # Grants are left in place: inert once the routes check the old codes again.
    pass
