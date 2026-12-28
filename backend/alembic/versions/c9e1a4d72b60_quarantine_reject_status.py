"""quarantine status: add the Reject value

init_db seeds the defaults only while the attribute has no values, so installs that
already have the list get Reject here. It holds like every status but OK.

Revision ID: c9e1a4d72b60
Revises: a7d3c91e5b24
"""
from alembic import op

revision = 'c9e1a4d72b60'
down_revision = 'a7d3c91e5b24'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # An empty list is left to init_db, and a Reject/Rejected the plant typed itself stays the only one.
    op.execute("""
        INSERT INTO attribute_values (id, attribute_id, value)
        SELECT gen_random_uuid(), a.id, 'Reject'
        FROM attributes a
        WHERE a.system_role = 'quarantine_status'
          AND EXISTS (SELECT 1 FROM attribute_values v WHERE v.attribute_id = a.id)
          AND NOT EXISTS (
              SELECT 1 FROM attribute_values v
              WHERE v.attribute_id = a.id AND lower(btrim(v.value)) IN ('reject', 'rejected')
          )
    """)


def downgrade() -> None:
    # Left in place: lots may already carry it.
    pass
