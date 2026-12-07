"""release pick lists left open on closed sales orders

Closing a sales order (short-close DELIVERED or CANCELLED) used to leave its
unshipped pick lists open, and an open pick list holds its cartons away from
every other order's Allocate from stock. Closing now cancels them; this
cancels the ones already stranded (pick lists not loaded on a shipment).

Revision ID: c4f6a8b0d2e1
Revises: b8e0f2a4c6d5
"""
from alembic import op

revision = 'c4f6a8b0d2e1'
down_revision = 'b8e0f2a4c6d5'
branch_labels = None
depends_on = None


def upgrade():
    op.execute("""
        UPDATE pick_lists pl SET status = 'CANCELLED'
        FROM sales_orders so
        WHERE so.id = pl.sales_order_id
          AND so.status IN ('DELIVERED', 'CANCELLED')
          AND pl.status NOT IN ('DISPATCHED', 'CANCELLED')
          AND pl.shipment_id IS NULL
    """)


def downgrade():
    # Data fix only: which pick lists were open is not recorded, so nothing to undo.
    pass
