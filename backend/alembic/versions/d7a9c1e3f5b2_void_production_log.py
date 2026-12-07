"""void a production log

A wrongly entered MO/WO log is undone by posting the opposite of the stock rows it
wrote, and the log is kept, marked voided. Adds:
  * mo_completions.voided_at / voided_by / void_reason
  * stock_ledger.completion_id — which log wrote the row (only logs posted from
    now on carry it, so only those can be voided)
  * batch_consumptions.completion_id / voided_at — the lot links a log made,
    dropped from lot tracing once it is voided
  * the `work_order.void_log` permission, granted to no role: admins have it
    through admin.access until someone hands it out.

Revision ID: d7a9c1e3f5b2
Revises: c4f6a8b0d2e1
"""
import uuid
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'd7a9c1e3f5b2'
down_revision = 'c4f6a8b0d2e1'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('mo_completions', sa.Column('voided_at', sa.DateTime(), nullable=True))
    op.add_column('mo_completions', sa.Column('voided_by', sa.String(length=128), nullable=True))
    op.add_column('mo_completions', sa.Column('void_reason', sa.String(length=512), nullable=True))

    op.add_column('stock_ledger', sa.Column('completion_id', postgresql.UUID(as_uuid=True), nullable=True))
    op.create_index(op.f('ix_stock_ledger_completion_id'), 'stock_ledger', ['completion_id'])
    op.create_foreign_key(op.f('fk_stock_ledger_completion_id_mo_completions'), 'stock_ledger',
                          'mo_completions', ['completion_id'], ['id'], ondelete='SET NULL')

    op.add_column('batch_consumptions', sa.Column('completion_id', postgresql.UUID(as_uuid=True), nullable=True))
    op.add_column('batch_consumptions', sa.Column('voided_at', sa.DateTime(), nullable=True))
    op.create_index(op.f('ix_batch_consumptions_completion_id'), 'batch_consumptions', ['completion_id'])
    op.create_foreign_key(op.f('fk_batch_consumptions_completion_id_mo_completions'), 'batch_consumptions',
                          'mo_completions', ['completion_id'], ['id'], ondelete='SET NULL')

    conn = op.get_bind()
    if not conn.execute(sa.text("SELECT 1 FROM permissions WHERE code = 'work_order.void_log'")).first():
        conn.execute(
            sa.text("INSERT INTO permissions (id, code, description) VALUES (:id, 'work_order.void_log', 'Void Production Logs')"),
            {"id": str(uuid.uuid4())},
        )


def downgrade():
    op.drop_constraint(op.f('fk_batch_consumptions_completion_id_mo_completions'), 'batch_consumptions', type_='foreignkey')
    op.drop_index(op.f('ix_batch_consumptions_completion_id'), table_name='batch_consumptions')
    op.drop_column('batch_consumptions', 'voided_at')
    op.drop_column('batch_consumptions', 'completion_id')
    op.drop_constraint(op.f('fk_stock_ledger_completion_id_mo_completions'), 'stock_ledger', type_='foreignkey')
    op.drop_index(op.f('ix_stock_ledger_completion_id'), table_name='stock_ledger')
    op.drop_column('stock_ledger', 'completion_id')
    op.drop_column('mo_completions', 'void_reason')
    op.drop_column('mo_completions', 'voided_by')
    op.drop_column('mo_completions', 'voided_at')
