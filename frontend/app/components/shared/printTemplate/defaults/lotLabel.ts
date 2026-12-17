/**
 * Built-in lot sticker layout — transcription of the hand-built card that lived in
 * LotLabelPrintModal. Same chrome as the bag/beam labels (defaults/outputLabel.ts).
 */

import type { PrintLayout } from '../types';
import { PRINT_FONT } from '../../typography';
import { LABEL_PAPER, labelHeader, labelLotHero, labelSignature } from './outputLabel';

export const LOT_LABEL_DEFAULT: PrintLayout = {
    version: 1, paper: LABEL_PAPER, fontFamily: PRINT_FONT, paddingMm: 0,
    bands: [
        // The heading is the printing screen's ("LABEL SISA / LEFTOVER" off a split).
        labelHeader('lotlabel', { field: 'lotlabel.heading' }, 'Scan = Lot'),
        labelLotHero('lotlabel', 'NO. LOT (KANTONG)'),
        {
            id: 'label_metrics', type: 'grid', gap: 6, cellBox: '1px solid #999', marginBottom: 6,
            items: [
                // Stacked, not side by side: UTAS only prints on a beam lot, and grid
                // cells are fixed-position, so a hidden half would leave a gap.
                { field: 'lotlabel.ends', col: 1, span: 12, row: 1, fontSize: 24, bold: true, showLabel: true, label: 'UTAS / ENDS', hideWhenEmpty: true },
                { field: 'lotlabel.weight', col: 1, span: 12, row: 2, fontSize: 24, bold: true, showLabel: true, label: 'BERAT / WEIGHT' },
            ],
        },
        {
            id: 'label_identity', type: 'keyvalue', labelWidth: '26%', marginBottom: 6,
            rows: [
                { field: 'lotlabel.item_name', label: 'Artikel', span: 3, bold: true },
                { field: 'lotlabel.item_code', label: 'Kode', span: 3, fontSize: 10, mono: true },
                { field: 'lotlabel.size', label: 'Size', span: 3, bold: true, hideWhenEmpty: true },
                { field: 'lotlabel.size_reason', label: 'Ganti size', span: 3, fontSize: 9, hideWhenEmpty: true, since: '2026-12-17' },
                { field: 'lotlabel.color', label: 'Warna', span: 1, hideWhenEmpty: true },
                { field: 'lotlabel.color_code', label: 'Kode Warna', span: 1, bold: true, hideWhenEmpty: true },
                { field: 'lotlabel.combo', label: 'Combo', span: 3, bold: true, hideWhenEmpty: true },
                { field: 'lotlabel.location', label: 'Lokasi', span: 3 },
                { field: 'lotlabel.notes', label: 'Catatan', span: 3, fontSize: 9, hideWhenEmpty: true },
            ],
        },
        {
            id: 'label_components', type: 'table', source: 'lotlabel_components',
            // Same wording as the Kartu Kerja's materials table, which the floor asked to match.
            title: 'Material (berdasarkan BOM)', titleUppercase: true, fontSize: 9, hideWhenEmpty: true, marginBottom: 6,
            columns: [{ field: 'item', label: 'Komponen', align: 'left' }],
        },
        ...labelSignature('lotlabel'),
    ],
};
