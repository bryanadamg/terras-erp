"""dyeing runs: a bath set up but never started is no longer IN_PROGRESS

`dyeing_runs.status` is a stored cache of dyeing_run_service.derive_status, which
now reads only the start stamp. Rows marked running by their bath volume alone go
back to waiting (or to colour matching, when that was stamped).

Revision ID: d1f4b7a93c52
Revises: c7e2a9d41b06
"""
from alembic import op

revision = 'd1f4b7a93c52'
down_revision = 'c7e2a9d41b06'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        UPDATE dyeing_runs
        SET status = CASE WHEN color_matching_at IS NULL THEN 'PENDING' ELSE 'COLOR_MATCHING' END
        WHERE status = 'IN_PROGRESS' AND started_at IS NULL
    """)


def downgrade() -> None:
    op.execute("""
        UPDATE dyeing_runs SET status = 'IN_PROGRESS'
        WHERE status IN ('PENDING', 'COLOR_MATCHING') AND started_at IS NULL
          AND volume_air_liters IS NOT NULL
    """)
