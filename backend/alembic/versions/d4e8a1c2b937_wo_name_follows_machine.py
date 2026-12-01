"""work order name follows its machine

Revision ID: d4e8a1c2b937
Revises: fa50027fc0a0
Create Date: 2026-12-01 17:45:00

Data only. A work order's name defaults to its machine's name (else its code), but
moving it to another machine left the old name — the Work Queue kept showing the
old loom. The API now renames on a move (work_center_service.follow_machine_name);
this fixes the orders moved before that: a name that is exactly another machine's
name, or the order's own code once it has a machine, takes its current machine's.
"""
from typing import Sequence, Union
from alembic import op


revision: str = 'd4e8a1c2b937'
down_revision: Union[str, None] = 'fa50027fc0a0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("""
        UPDATE work_orders wo
        SET name = wc.name
        FROM work_centers wc
        WHERE wc.id = wo.work_center_id
          AND wo.name IS DISTINCT FROM wc.name
          AND (
                wo.name = wo.code
             OR EXISTS (SELECT 1 FROM work_centers o WHERE o.name = wo.name AND o.id <> wc.id)
          )
    """)


def downgrade() -> None:
    # The old (stale) names aren't kept anywhere; nothing to restore.
    pass
