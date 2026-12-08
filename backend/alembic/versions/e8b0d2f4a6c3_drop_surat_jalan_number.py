"""drop the stored Surat Jalan number

The client runs the Surat Jalan series on paper: the number is typed on the
print dialog each time and printed only, never kept. Drops:
  * shipments.delivery_note_number (and its index)
  * pick_lists.delivery_note_number (legacy, pre-Shipment rows)
  * the SURAT_JALAN counter in number_ranges

Downgrade restores the empty columns; the dropped numbers are not recoverable.

Revision ID: e8b0d2f4a6c3
Revises: d7a9c1e3f5b2
"""
from alembic import op
import sqlalchemy as sa

revision = 'e8b0d2f4a6c3'
down_revision = 'd7a9c1e3f5b2'
branch_labels = None
depends_on = None


def upgrade():
    op.drop_index('ix_shipments_delivery_note_number', table_name='shipments')
    op.drop_column('shipments', 'delivery_note_number')
    op.drop_column('pick_lists', 'delivery_note_number')
    op.execute("DELETE FROM number_ranges WHERE range_key = 'SURAT_JALAN'")


def downgrade():
    op.add_column('pick_lists', sa.Column('delivery_note_number', sa.String(length=64), nullable=True))
    op.add_column('shipments', sa.Column('delivery_note_number', sa.String(length=64), nullable=True))
    op.create_index('ix_shipments_delivery_note_number', 'shipments', ['delivery_note_number'])
