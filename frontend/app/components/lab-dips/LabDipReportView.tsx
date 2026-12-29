'use client';

import { xlsDateTime } from '../shared/ExportExcelButton';
import { LV_XP_FONT } from '../shared/listViewTheme';
import AttemptReportView, { ELLIPSIS, ReportTag, type AttemptReportConfig } from '../shared/AttemptReportView';

const KIND_LABEL: Record<string, string> = { FG: 'Finished Goods', YARN: 'Yarn' };

/** Lab dip report: counts of logged transitions (`lab_dip_item_events`). */
const CONFIG: AttemptReportConfig = {
    noun: 'lab dip',
    path: 'lab-dips',
    grant: 'lab_dip_request.export',
    filePrefix: 'labdip-report',
    sheet: 'Lab Dip Report',
    groups: { customer: 'Customer', kind: 'Book', month: 'Month' },
    groupValue: (groupBy, label) => (groupBy === 'kind' ? (KIND_LABEL[label] || label) : label),
    filter: {
        param: 'kind', all: 'All Books', width: 148, title: 'Lab dip book',
        options: Object.entries(KIND_LABEL).map(([id, label]) => ({ id, label })),
    },
    tiles: t => [
        { key: 'variants', label: 'Variants', value: t.variants, hint: 'Distinct lab dip variants with activity in range', family: 'blue' },
        { key: 'requests', label: 'Requests', value: t.requests, hint: 'Lab dip requests touched in range', family: 'gray' },
        { key: 'dips', label: 'Dipped', value: t.dips ?? 0, hint: 'Times a variant was put In Progress (a re-dip counts again)', family: 'amber' },
    ],
    avgTile: t => ({ key: 'avg', label: 'Dips / Variant', value: t.avg_dips_per_variant ?? 0, hint: 'Dip runs per variant — above 1 means re-dips', family: 'gray' }),
    summaryCounts: [{ key: 'dips', label: 'Dipped', width: 90 }],
    rowKey: 'item_id',
    codeColumn: {
        key: 'request_code', label: 'Request', width: 130,
        title: r => `${r.request_code} · ${KIND_LABEL[r.kind] || r.kind}`,
    },
    columns: [
        {
            key: 'variant_code', label: 'Variant', width: 110, style: { fontFamily: LV_XP_FONT },
            title: r => (r.approved_color_code ? `Approved color ${r.approved_color_code}` : r.variant_code),
            cell: r => <>{r.approved_color_code || r.variant_code}{r.kind === 'YARN' && <ReportTag family="blue">YARN</ReportTag>}</>,
        },
        {
            key: 'item_code', label: 'Item', style: ELLIPSIS, sort: r => r.item_code || '',
            title: r => `${r.item_code || ''}${r.item_name ? ` · ${r.item_name}` : ''}${r.customer_article_code ? ` · ${r.customer_article_code}` : ''}`,
            cell: r => <>{r.item_code || '—'}{r.item_name ? ` · ${r.item_name}` : ''}</>,
        },
        { key: 'dips', label: 'Dipped', width: 80, count: 'amber' },
    ],
    exportColumns: [
        { label: 'Request', value: r => r.request_code },
        { label: 'Book', value: r => KIND_LABEL[r.kind] || r.kind },
        { label: 'Customer', value: r => r.customer_name },
        { label: 'Variant', value: r => r.variant_code },
        { label: 'Item', value: r => r.item_code },
        { label: 'Article', value: r => r.customer_article_code },
        { label: 'Season', value: r => r.season },
        { label: 'Dipped', value: r => r.dips },
        { label: 'Rejected', value: r => r.rejects },
        { label: 'Approved', value: r => r.approvals },
        { label: 'Approved Color', value: r => r.approved_color_code },
        { label: 'Current Status', value: r => r.status },
        { label: 'Last Activity', value: r => xlsDateTime(r.last_event_at) },
    ],
    runsText: t => `${t.dips ?? 0} dipped`,
};

export default function LabDipReportView() {
    return <AttemptReportView config={CONFIG} />;
}
