'use client';

import { useMemo } from 'react';
import { useData } from '../../context/DataContext';
import { xlsDateTime } from '../shared/ExportExcelButton';
import AttemptReportView, { ELLIPSIS, ReportTag, type AttemptReportConfig } from '../shared/AttemptReportView';

/** Sample development report: counts of logged transitions (`sample_color_events`). */
const CONFIG: Omit<AttemptReportConfig, 'filter'> = {
    noun: 'sample',
    path: 'samples',
    grant: 'sample_request.export',
    filePrefix: 'sample-report',
    sheet: 'Sample Report',
    groups: { customer: 'Customer', category: 'Category', month: 'Month' },
    tiles: t => [
        { key: 'variants', label: 'Variants', value: t.variants, hint: 'Distinct variants with activity in range', family: 'blue' },
        { key: 'processes', label: 'Processed', value: t.processes ?? 0, hint: 'Times a variant was put In Production', family: 'amber' },
        { key: 'sent', label: 'Sent', value: t.sent ?? 0, hint: 'Times a variant was sent to the customer', family: 'blue' },
    ],
    avgTile: t => ({ key: 'avg', label: 'Runs / Variant', value: t.avg_processes_per_variant ?? 0, hint: 'Process runs per variant — above 1 means remakes', family: 'gray' }),
    summaryCounts: [
        { key: 'processes', label: 'Processed', width: 90 },
        { key: 'sent', label: 'Sent', width: 80 },
    ],
    rowKey: 'color_id',
    codeColumn: { key: 'sample_code', label: 'Sample', width: 130 },
    columns: [
        {
            key: 'variant_name', label: 'Variant', style: ELLIPSIS,
            title: r => `${r.variant_name}${r.customer_article_code ? ` · ${r.customer_article_code}` : ''}`,
            cell: r => <>{r.variant_name}{r.is_repeat && <ReportTag family="amber">REPEAT</ReportTag>}</>,
        },
        { key: 'processes', label: 'Processed', width: 90, count: 'amber' },
        { key: 'sent', label: 'Sent', width: 70, count: 'blue' },
    ],
    exportColumns: [
        { label: 'Sample', value: r => r.sample_code },
        { label: 'Customer', value: r => r.customer_name },
        { label: 'Article', value: r => r.customer_article_code },
        { label: 'Category', value: r => r.category },
        { label: 'Variant', value: r => r.variant_name },
        { label: 'Repeat', value: r => (r.is_repeat ? 'Yes' : 'No') },
        { label: 'Processes', value: r => r.processes },
        { label: 'Sent', value: r => r.sent },
        { label: 'Rejected', value: r => r.rejects },
        { label: 'Approved', value: r => r.approvals },
        { label: 'Current Status', value: r => r.status },
        { label: 'Last Activity', value: r => xlsDateTime(r.last_event_at) },
    ],
    runsText: t => `${t.processes ?? 0} processed`,
};

export default function SampleReportView() {
    const { attributes } = useData();
    const config = useMemo<AttemptReportConfig>(() => {
        const attr = (attributes as any[]).find((a: any) => a.system_role === 'sample_category');
        const options = (attr?.values ?? []).map((v: any) => ({ id: String(v.id), label: v.value as string }));
        return { ...CONFIG, filter: { param: 'category_value_id', all: 'All Categories', width: 140, options } };
    }, [attributes]);
    return <AttemptReportView config={config} />;
}
