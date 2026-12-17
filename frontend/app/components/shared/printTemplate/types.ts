/**
 * Print template layout types.
 *
 * A layout is an ordered list of BANDS stacked vertically down the page. Bands
 * flow — they are never absolutely positioned — which is what keeps variable-row
 * tables (BOM components, ledger rows) paginating correctly. Freedom lives
 * *inside* a band: `grid` bands place fields on a 12-column grid, `keyvalue`
 * bands order label/value rows, `table` bands pick and size columns.
 *
 * The backend stores this untouched (see api/print_templates.py). This file and
 * TemplateRenderer.tsx are the only interpreters.
 */

export type Align = 'left' | 'center' | 'right';

/**
 * How one field is styled. Shared by standalone grid cells and by fields inside a
 * stacked cell.
 */
export interface FieldSpec {
    /** Field key from the doc type's registry (see fieldRegistry.ts). */
    field: string;
    fontSize?: number;
    bold?: boolean;
    mono?: boolean;
    align?: Align;
    color?: string;
    /** Uppercase mini-label drawn above the value (the "QTY (KG)" caption style). */
    showLabel?: boolean;
    /** Override the registry's label text. */
    label?: string;
    /** Override the registry's unit suffix; '' removes it. */
    unit?: string;
    /** Clamp long values to N lines (0/undefined = no clamp). */
    maxLines?: number;
    /**
     * Omit the item entirely when the value resolves empty, instead of printing an
     * em dash. Use for optional chrome (a company name on an unbranded card) where
     * a dash would read as a misprint.
     */
    hideWhenEmpty?: boolean;
    /** `qr` fields only: rendered pixel size and the caption under it. */
    qrSize?: number;
    qrCaption?: string;
    /** Printed inline before the value, in normal weight ("No : "). */
    prefix?: string;
    /** Printed instead of the em dash when the value is empty; '' prints nothing. */
    emptyText?: string;
    uppercase?: boolean;
    /** `static` fields (`__text`) only: the literal text printed. */
    text?: string;
    /** `image` fields only: max rendered height, px. */
    imageHeight?: number;
    /** Serif face (document titles like "Sales Order Confirmation"). */
    serif?: boolean;
    /** Letter spacing, px. */
    letterSpacing?: number;
    /** Print the prefix bold too (a bold "No :" label before a plain value). */
    prefixBold?: boolean;
    /** `qr` fields only: draw the 2px box around the code. Default true. */
    qrFrame?: boolean;
    /** Built-in defaults only, in a grid `stack`: the day this was added (YYYY-MM-DD).
     *  A saved layout gets it stacked under the field before it (layoutMerge). */
    since?: string;
}

/**
 * A positioned cell in a `grid` band. Holds either a single field or a vertical
 * `stack` of them.
 *
 * The stack exists because CSS grid cannot put a tall item beside a tight column of
 * short ones: a row-spanning cell distributes its height across the rows it spans,
 * so a 140px QR next to three text lines stretched each line to ~53px apart. A
 * stack keeps those lines in ONE cell at their natural spacing, with the QR in a
 * sibling cell on the same row.
 */
export interface GridItem extends Omit<FieldSpec, 'field'> {
    /** The field rendered in this cell. Ignored (and optional) when `stack` is set. */
    field?: string;
    /** 1-based column start on the 12-col grid. */
    col: number;
    /** Column count, 1..12. */
    span: number;
    /** 1-based row. Items sharing a row sit side by side. */
    row: number;
    rowSpan?: number;
    /**
     * When present, `field` is ignored and these render stacked top-to-bottom in
     * this one cell.
     */
    stack?: FieldSpec[];
    /** Gap between stacked fields, px. */
    stackGap?: number;
    /** This cell's own vertical alignment, overriding the band's `alignItems`. */
    valign?: 'start' | 'center' | 'end' | 'stretch';
}

/** A label/value row inside a `keyvalue` band. */
export interface KeyValueRow {
    field: string;
    /** Label cell text. Falls back to the registry label; '{auto}' takes the value's own label. */
    label?: string;
    /** How many value columns this row's value spans (1..3). */
    span?: number;
    bold?: boolean;
    fontSize?: number;
    /** Drop the row entirely when the value resolves empty (conditional rows). */
    hideWhenEmpty?: boolean;
    /** Draw an underline in the value cell for hand-written entry. */
    fill?: boolean;
    unit?: string;
    /** Printed instead of the em dash when the value is empty; '' prints nothing. */
    emptyText?: string;
    /** Value alignment within its cell. */
    align?: Align;
    /** Monospace value (codes). */
    mono?: boolean;
    /** `__text` rows only: the literal value printed (footer notes, fixed terms). */
    text?: string;
    /** Built-in defaults only: the day this was added (YYYY-MM-DD). A saved layout
     *  gets it after the row before it, when it still has that row (layoutMerge). */
    since?: string;
}

/** A column inside a `table` band. */
export interface TableColumn {
    /** Column key exposed by the band's row source (see rowSources.ts). */
    field: string;
    /**
     * Built-in defaults only: the day this was added (YYYY-MM-DD). A layout the
     * client saved before then gets it merged in (templateStore.resolveLayout);
     * one saved after has seen it, so a deliberate removal stays removed.
     */
    since?: string;
    label: string;
    width?: string;
    align?: Align;
    bold?: boolean;
    decimals?: number;
    /**
     * What to print when the value is null. Defaults to an em dash. Columns the
     * operator fills in by hand (e.g. "Aktual" before anything is logged) set ''
     * so the cell prints blank rather than dashed.
     */
    emptyText?: string;
    /** Heading alignment when it differs from the cells (a right-aligned qty under a centred heading). */
    headerAlign?: Align;
    /** Monospace cells (codes, carton numbers). */
    mono?: boolean;
    /** Cell text colour. A row's own `_style` for this column wins. */
    color?: string;
    /** Composite `{ title, lines }` cells: print the detail lines grey and a size smaller. */
    mutedDetail?: boolean;
    /**
     * This column's cell in the table's footer row. The row is drawn when any column
     * has one; columns without one get an unbordered blank, so a footer can sit
     * under just the last few columns. Keyed per column rather than as a positional
     * list so reordering columns carries the footer along.
     */
    footer?: TableFooterCell;
}

export interface TableFooterCell {
    /** Literal text ("Total :"). */
    text?: string;
    /** Or a document field (e.g. a total the doc type exposes). */
    field?: string;
    bold?: boolean;
    align?: Align;
    /** Draw the cell's border. Default true. */
    border?: boolean;
}

/** A column inside a `tally` band (the hand-fill grids). */
export interface TallyColumn {
    label: string;
    width?: string;
    /** Pre-print the row number in this column instead of leaving it blank. */
    autoNumber?: boolean;
}

interface BandBase {
    id: string;
    /**
     * Built-in defaults only: the day this was added (YYYY-MM-DD). A layout the
     * client saved before then gets it merged in (templateStore.resolveLayout);
     * one saved after has seen it, so a deliberate removal stays removed.
     */
    since?: string;
    /** Band visibility. Hidden bands stay in the layout so toggling is lossless. */
    show?: boolean;
    /**
     * Small caption above the band. The literal `'{auto}'` defers to the row
     * source's suggested title (see rowSources.ts).
     */
    title?: string;
    titleUppercase?: boolean;
    /** Space below the band, px. */
    marginBottom?: number;
    /** CSS border shorthand drawn around the band. */
    box?: string;
    /** CSS border shorthand drawn under the band. */
    borderBottom?: string;
    /** CSS border shorthand drawn above the band. */
    borderTop?: string;
    padding?: string;
}

export interface GridBand extends BandBase {
    type: 'grid';
    items: GridItem[];
    /** Row gap / column gap, px. */
    gap?: number;
    /** Draw each item in its own bordered cell (the Qty/Ends metric-box look). */
    cellBox?: string;
    /** Vertical alignment of items within their grid rows. */
    alignItems?: 'start' | 'center' | 'end' | 'stretch';
}

export interface KeyValueBand extends BandBase {
    type: 'keyvalue';
    rows: KeyValueRow[];
    /** Width of the label column, e.g. '24%'. */
    labelWidth?: string;
    labelFontSize?: number;
    valueFontSize?: number;
    /**
     * `boxed` (default): shaded label cells in a ruled grid, the card look.
     * `plain`: unruled `Label : value` lines, the letterhead look of a delivery note.
     */
    variant?: 'boxed' | 'plain';
    /** `plain` only: what sits between label and value. Default ': '; '' for a numbered list. */
    separator?: string;
    /** `plain` only: bold labels. */
    labelBold?: boolean;
    /** `boxed` only: cell rule colour (default #bbb) and label shading ('none' for white). */
    ruleColor?: string;
    labelBackground?: string;
    /** Width of the whole block, e.g. '42%' — a totals box that sits to one side. */
    width?: string;
    /** Which side a narrowed block sits on. */
    blockAlign?: Align;
}

export interface TableBand extends BandBase {
    type: 'table';
    /** Row source id from rowSources.ts. */
    source: string;
    columns: TableColumn[];
    fontSize?: number;
    /** Hide the whole band when the source yields no rows. */
    hideWhenEmpty?: boolean;
    /** Pad with blank rows up to this count — room for hand annotations. */
    minRows?: number;
    /** Cell rule colour. Default #bbb. */
    ruleColor?: string;
    /** Heading row background. Default #f0f0f0; 'none' for an unshaded heading. */
    headerBackground?: string;
    /** Height of the blank padding rows, px — room to write a line by hand. */
    padRowHeight?: number;
    /** Shade every second data row this colour. */
    stripe?: string;
    /** A merged row saying so when the source has no rows (e.g. "No cartons picked"). */
    emptyMessage?: string;
    /** Drop the footer row when every footer cell comes out blank. */
    hideBlankFooter?: boolean;
}

/**
 * Per-row styling a row source may attach — the data decides, not the layout:
 * `_style: { [columnField]: CellStyle }` colours one cell (a red shortfall), and a
 * row with `_group: 'text'` prints as a full-width heading row instead of cells
 * (one per location on a pull sheet).
 */
export interface CellStyle {
    color?: string;
    bold?: boolean;
    background?: string;
}

export interface TallyBand extends BandBase {
    type: 'tally';
    columns: TallyColumn[];
    rows: number;
    fontSize?: number;
    /** Cell min-height in px — controls how much room the operator gets to write. */
    cellHeight?: number;
    /**
     * Numbered-box variant (the "Cek / 10 mnt" grid): ignores `columns` and draws
     * `rows * boxesPerRow` sequentially numbered write-in boxes.
     */
    boxes?: number;
    boxesPerRow?: number;
    /** Trailing summary row: e.g. { label: 'Jumlah', totalLabel: 'Total' }. */
    totalRow?: { label: string; totalLabel?: string };
}

export interface SignatureBand extends BandBase {
    type: 'signature';
    /** Small print in the bottom-left (traceability footer). */
    footerFields?: { field: string; fontSize?: number }[];
    /**
     * `line` (default): a signing line with the caption under it, boxes right-aligned.
     * `block`: equal columns across the page, caption on top, blank signing space
     * below, then any `fields` (the delivery-note "Hormat Kami / company" block).
     */
    variant?: 'line' | 'block';
    /** `block` only: caption and line text size, px. Default 9. */
    fontSize?: number;
    /** `block` only: text alignment inside each column. */
    align?: Align;
    /** `block` only: print the first line under the signing space in bold (default true). */
    boldFirstLine?: boolean;
    /** `align` (block only) overrides the band's alignment for one box — a right-hand "Approved by". */
    boxes: { caption: string; width?: number; height?: number; fields?: string[]; align?: Align }[];
}

export interface SpacerBand extends BandBase {
    type: 'spacer';
    /** Minimum height, px. Grows to fill remaining page height. */
    minHeight?: number;
}

export type Band =
    | GridBand
    | KeyValueBand
    | TableBand
    | TallyBand
    | SignatureBand
    | SpacerBand;

/** The discriminator on its own — for menus and factories over band types. */
export type BandType = Band['type'];

export type PaperSize = 'A4' | 'A5' | 'A6' | 'custom';

export interface PaperSpec {
    size: PaperSize;
    /**
     * `custom` only: the sheet as quoted in PORTRAIT, mm. `orientation` swaps them at
     * render time, so flipping orientation never rewrites these. Ignored (but kept,
     * so switching back to custom remembers them) for named sizes. Resolve both
     * through `paper.ts` — never read these fields raw.
     */
    widthMm?: number;
    heightMm?: number;
    orientation: 'portrait' | 'landscape';
    marginMm: number;
}

export interface PrintLayout {
    /** Bumped only on breaking shape changes; the renderer migrates forward. */
    version: 1;
    paper: PaperSpec;
    /** Base font family + colour for the whole document. */
    fontFamily?: string;
    /**
     * Inset between the paper edge and the document content, mm. This is *on top of*
     * the printer's page margin (`paper.marginMm`) — the page margin is what the
     * printer cannot reach, this is breathing room the design asks for.
     */
    paddingMm?: number;
    bands: Band[];
}

/** What a saved template looks like coming back from the API. */
export interface PrintTemplateRecord {
    id: string;
    doc_type: string;
    layout: PrintLayout;
    paper: PaperSpec | null;
    updated_by_id: string | null;
    updated_at: string;
}
