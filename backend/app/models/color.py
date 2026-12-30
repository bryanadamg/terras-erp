import uuid
from datetime import datetime
from typing import Optional, List
from sqlalchemy import String, Text, DateTime, ForeignKey, Float, Index, func
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship
from app.db.base import Base


class Color(Base):
    """Color library master record. Industry-standard shade reference:
    Pantone (communication) + Colour Index (dye classification) + spectro note.
    `attribute_value_id` mirrors this color to a `Color Code` (system_role='labdip_color')
    AttributeValue (1:1) so the legacy LabDip color dropdown keeps resolving during the
    transition (Option A). The variant `Colors` attribute is left untouched."""

    __tablename__ = "colors"
    # GIN trigram indexes carry the substring search over ~30k codes; a btree on
    # these columns cannot answer a LIKE '%x%'. Declared here so autogenerate
    # stops proposing to drop them.
    __table_args__ = tuple(
        Index(
            f"ix_colors_{col}_trgm",
            col,
            postgresql_using="gin",
            postgresql_ops={col: "gin_trgm_ops"},
        )
        for col in ("code", "name", "pantone_ref", "customer_color_code")
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    name: Mapped[str] = mapped_column(String(255), index=True)
    pantone_ref: Mapped[Optional[str]] = mapped_column(String(64), nullable=True, index=True)
    colour_index: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    hex: Mapped[Optional[str]] = mapped_column(String(9), nullable=True)
    substrate: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    # Which dye house a shade belongs to: ELASTIC (celup elastic) or YARN (celup
    # benang). Set by hand per colour; NULL until someone categorises it.
    dye_category: Mapped[Optional[str]] = mapped_column(String(16), nullable=True, index=True)
    # CIELAB (L*a*b*) — the critical objective shade identity the client completes after
    # approval. L* 0–100 (lightness), a*/b* ≈ −128..127 (green↔red / blue↔yellow).
    # Meaningless without the measurement condition, so illuminant/observer is stored too.
    l_star: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    a_star: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    b_star: Mapped[Optional[float]] = mapped_column(Float, nullable=True)
    lab_illuminant: Mapped[Optional[str]] = mapped_column(String(32), nullable=True)
    customer_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("partners.id"), nullable=True, index=True
    )
    customer_color_code: Mapped[Optional[str]] = mapped_column(String(128), nullable=True)
    spectro_notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    notes: Mapped[Optional[str]] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="active", index=True)
    attribute_value_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("attribute_values.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # User-picked link to an existing `Colors` (system_role='color') variant value —
    # separate from attribute_value_id above (the auto-mirrored labdip_color entry).
    # Lets a library shade resolve to the product variant it's produced as, without
    # creating/renaming variant values from here (that stays owner of ColorsVariantView).
    variant_attribute_value_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("attribute_values.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # PLM lineage: the approved LabDip dip line this shade was spawned from (mirrors
    # Item.source_color_id). Note lab_dip_lines also has color_id -> colors, so the two
    # tables reference each other; both nullable, FKs disambiguated via foreign_keys=.
    source_lab_dip_line_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("lab_dip_lines.id", ondelete="SET NULL"), nullable=True, index=True
    )
    # Item the shade was approved for, set directly when the lab dip happened outside
    # this system (no LabDipItem to derive it from). Approval-minted shades also stamp it.
    item_id: Mapped[Optional[uuid.UUID]] = mapped_column(
        UUID(as_uuid=True), ForeignKey("items.id", ondelete="SET NULL"), nullable=True, index=True
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    customer = relationship("Partner", foreign_keys=[customer_id])
    attribute_value = relationship("AttributeValue", foreign_keys=[attribute_value_id])
    variant_attribute_value = relationship("AttributeValue", foreign_keys=[variant_attribute_value_id])
    source_lab_dip_line = relationship("LabDipLine", foreign_keys=[source_lab_dip_line_id])
    item = relationship("Item", foreign_keys=[item_id])
    recipes: Mapped[List["DyeRecipe"]] = relationship("DyeRecipe", back_populates="color")

    @property
    def lab(self) -> Optional[dict]:
        """The measured L*a*b* as one value, or None while the shade is unmeasured."""
        if self.l_star is None and self.a_star is None and self.b_star is None:
            return None
        return {"l": self.l_star, "a": self.a_star, "b": self.b_star, "illuminant": self.lab_illuminant}
