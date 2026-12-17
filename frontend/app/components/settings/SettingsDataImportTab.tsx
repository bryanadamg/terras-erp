'use client';

// Settings → Data Import: the client checks, then imports, the legacy migration
// workbook Bryan generates from the newest legacy backup (suppliers, raw items,
// opening stock, optional finished-goods items). The server is the authority on
// what each sheet would do — this tab only uploads, lists sheets and shows the
// report. Import is insert-only and safe to repeat (see services/data_import_service).

import { useEffect, useMemo, useState } from 'react';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useToast } from '../shared/Toast';
import { API_BASE } from '../shared/apiBase';
import { saveResponse } from '../shared/download';
import WorkbookGrid, { GridColumn, GridSheet } from './WorkbookGrid';
import { xpBtn, XP_BTN, xpFont, ProgressBar } from '../shared/xpTheme';
import { Flag } from './settingsParts';
import { DetailSection, Callout } from '@bryanadamg/terras-ui/components/MasterDetail';

type Problem = { row: number | null; key: string | null; reason: string };
type SheetReport = { title: string; rows: number; selected: boolean; counts: Record<string, number>; problems: Problem[] };
type SheetSpec = { title: string; columns: GridColumn[] };
type Preview = { title: string; header: (string | null)[]; rows: { n: number; cells: (string | null)[] }[]; total: number };

// Stock reports posted/unchanged; master sheets report created/matched.
const fresh = (s: SheetReport) => s.counts.created ?? s.counts.posted ?? 0;
const existing = (s: SheetReport) => s.counts.matched ?? s.counts.unchanged ?? 0;

type Progress = { done: number; total: number; sheet: string };

/** The POST's event stream: progress events while it runs, then one result or error event. */
async function readStream(res: Response, onProgress: (p: Progress) => void): Promise<any> {
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
        const { value, done } = await reader.read();
        buf += decoder.decode(value || new Uint8Array(), { stream: !done });
        const events = buf.split('\n\n');
        buf = events.pop() || '';
        for (const ev of events) {
            if (!ev.startsWith('data: ')) continue;
            const msg = JSON.parse(ev.slice(6));
            if (msg.progress) onProgress(msg.progress);
            if (msg.error) throw new Error(msg.error);
            if (msg.result) return msg.result;
        }
        if (done) throw new Error('The connection closed before the server finished');
    }
}

export default function SettingsDataImportTab() {
    const { authFetch } = useData();
    const { t } = useLanguage();
    const { confirm } = useConfirm();
    const { showToast } = useToast();
    const [file, setFile] = useState<File | null>(null);
    const [sheets, setSheets] = useState<SheetReport[]>([]);
    const [ticked, setTicked] = useState<Set<string>>(new Set());
    const [busy, setBusy] = useState<'' | 'check' | 'run'>('');
    const [result, setResult] = useState<'' | 'checked' | 'imported'>('');
    const [progress, setProgress] = useState<Progress | null>(null);
    const [spec, setSpec] = useState<SheetSpec[]>([]);
    const [preview, setPreview] = useState<Preview[]>([]);

    useEffect(() => {
        authFetch(`${API_BASE}/data-import/spec`).then(r => (r.ok ? r.json() : { sheets: [] }))
            .then(d => setSpec(d.sheets || [])).catch(() => {});
    }, [authFetch]);

    const downloadTemplate = async () => {
        try {
            const res = await authFetch(`${API_BASE}/data-import/template`);
            if (!res.ok) throw new Error(res.statusText);
            await saveResponse(res, 'terras-data-import-template.xlsx');
        } catch (e: any) {
            showToast(e.message || 'Download failed', 'danger');
        }
    };

    // Before a workbook: the template's empty layout. After a check: the workbook
    // as uploaded, each refused row tinted with its reasons.
    const grid: GridSheet[] = useMemo(() => {
        const cols = new Map(spec.map(s => [s.title, s.columns]));
        if (!preview.length) {
            return spec.map(s => ({ title: s.title, header: s.columns.map(c => c.header), rows: [], total: 0, columns: s.columns }));
        }
        const report = new Map(sheets.map(s => [s.title, s]));
        return preview.map(p => {
            const problems = new Map<number, string[]>();
            const loose: string[] = [];
            for (const x of report.get(p.title)?.problems || []) {
                if (x.row == null) loose.push(x.key ? `${x.key}: ${x.reason}` : x.reason);
                else problems.set(x.row, [...(problems.get(x.row) || []), x.reason]);
            }
            return { ...p, columns: cols.get(p.title), problems, sheetProblem: loose.join('; ') || undefined };
        });
    }, [spec, preview, sheets]);

    const post = async (endpoint: 'check' | 'run', f: File, chosen?: Set<string>): Promise<SheetReport[]> => {
        const body = new FormData();
        body.append('file', f);
        if (chosen) body.append('sheets', Array.from(chosen).join(','));
        const res = await authFetch(`${API_BASE}/data-import/${endpoint}?stream=true`, { method: 'POST', body });
        if (!res.ok) {
            const err = await res.json().catch(() => ({}));
            throw new Error(err.detail || res.statusText);
        }
        const data = await readStream(res, setProgress);
        setPreview(data.preview || []);
        return data.sheets || [];
    };

    const run = async (endpoint: 'check' | 'run', f: File, chosen?: Set<string>) => {
        setBusy(endpoint);
        setProgress(null);
        try {
            const report = await post(endpoint, f, chosen);
            setSheets(report);
            if (!chosen) setTicked(new Set(report.filter(s => s.selected).map(s => s.title)));
            setResult(endpoint === 'run' ? 'imported' : 'checked');
            showToast(t(endpoint === 'run' ? 'data_import_done' : 'data_import_checked'), 'success');
        } catch (e: any) {
            showToast(e.message || 'Import failed', 'danger');
        } finally {
            setBusy('');
            setProgress(null);
        }
    };

    const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        setFile(f);
        setSheets([]);
        setPreview([]);
        run('check', f);
    };

    const onImport = async () => {
        if (!file || ticked.size === 0) return;
        const ok = await confirm({
            title: t('data_import_confirm_title'),
            message: t('data_import_confirm_message').replace('{n}', String(ticked.size)),
            confirmText: t('data_import_import'),
        });
        if (ok) run('run', file, ticked);
    };

    const toggle = (title: string) => setTicked(prev => {
        const next = new Set(prev);
        if (next.has(title)) next.delete(title); else next.add(title);
        return next;
    });

    const [activeSheet, setActiveSheet] = useState(0);
    const gridIndex = (title: string) => Math.max(0, grid.findIndex(g => g.title === title));

    // One card per sheet: tick it to import, click it to open it in the grid below.
    const sheetCard = (s: SheetReport) => {
        const on = grid[activeSheet]?.title === s.title;
        const n = { new: fresh(s), have: existing(s), bad: s.problems.length };
        const total = Math.max(1, n.new + n.have + n.bad);
        const bar = (v: number, color: string) => v > 0 && <span style={{ width: `${(v / total) * 100}%`, background: color }} />;
        return (
            <div key={s.title} onClick={() => setActiveSheet(gridIndex(s.title))} style={{
                border: `1px solid ${on ? '#1e6b3a' : '#c8c8c8'}`, boxShadow: on ? '0 0 0 1px #1e6b3a' : undefined,
                background: '#fff', borderRadius: 3, padding: '6px 8px', cursor: 'pointer', opacity: blocked(s) ? 0.6 : 1,
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input type="checkbox" checked={ticked.has(s.title)} disabled={blocked(s) || !!busy}
                        onClick={e => e.stopPropagation()} onChange={() => toggle(s.title)} />
                    <i className="bi bi-file-earmark-spreadsheet" style={{ color: '#1e6b3a' }} />
                    <b style={{ flex: 1 }}>{s.title}</b>
                    <span style={{ color: '#666' }}>{t('data_import_rows_n').replace('{n}', s.rows.toLocaleString())}</span>
                </div>
                {s.selected && !blocked(s) && (
                    <div style={{ display: 'flex', height: 4, margin: '6px 0', background: '#eee', borderRadius: 2, overflow: 'hidden' }}>
                        {bar(n.new, '#2e7d32')}{bar(n.have, '#9e9e9e')}{bar(n.bad, '#b42318')}
                    </div>
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: s.selected ? 0 : 6 }}>
                    {blocked(s) ? <Flag tone="red" icon="bi-x-octagon">{s.problems[0]?.reason}</Flag> : s.selected ? (<>
                        <Flag tone="green" icon="bi-plus-circle">{n.new.toLocaleString()} {t(result === 'imported' ? 'data_import_added' : 'data_import_new')}</Flag>
                        <Flag tone="gray" icon="bi-check2">{n.have.toLocaleString()} {t('data_import_existing')}</Flag>
                        <Flag tone={n.bad ? 'red' : 'green'} icon={n.bad ? 'bi-exclamation-triangle' : 'bi-check2-circle'}>
                            {n.bad ? `${n.bad.toLocaleString()} ${t('data_import_problems')}` : t('data_import_no_problems')}
                        </Flag>
                    </>) : <Flag tone="gray">{t('data_import_not_chosen')}</Flag>}
                </div>
            </div>
        );
    };

    // A sheet the server refuses outright reports itself unselected with a row-less
    // problem; it can't be ticked.
    const blocked = (s: SheetReport) => !s.selected && s.problems.some(p => p.row === null && p.key === null);

    return (
        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 16, fontFamily: xpFont, fontSize: 11 }}>
            <Callout tone="blue" icon={<i className="bi bi-info-circle" />}>{t('data_import_intro')}</Callout>

            <DetailSection
                title={t('data_import_workbook')}
                right={
                    <span style={{ display: 'flex', gap: 4 }}>
                        <button type="button" className={XP_BTN} style={xpBtn({ padding: '1px 8px' })} onClick={downloadTemplate}>
                            <i className="bi bi-file-earmark-excel" style={{ marginRight: 4 }} />{t('data_import_template')}
                        </button>
                        <label style={xpBtn({ padding: '1px 8px', marginBottom: 0 })}>
                            <i className="bi bi-file-earmark-arrow-up" style={{ marginRight: 4 }} />{t('data_import_choose_file')}
                            <input type="file" accept=".xlsx" hidden onChange={onPick} disabled={!!busy} />
                        </label>
                        <button type="button" className={XP_BTN} style={xpBtn({ padding: '1px 8px' })}
                            disabled={!file || !!busy || ticked.size === 0} onClick={() => file && run('check', file, ticked)}>
                            {busy === 'check' ? <span className="spinner-border spinner-border-sm" style={{ marginRight: 4 }} /> : <i className="bi bi-search" style={{ marginRight: 4 }} />}
                            {t('data_import_check')}
                        </button>
                        <button type="button" className={XP_BTN} style={xpBtn({ padding: '1px 8px' })}
                            disabled={!file || !!busy || ticked.size === 0 || result !== 'checked'} onClick={onImport}>
                            {busy === 'run' ? <span className="spinner-border spinner-border-sm" style={{ marginRight: 4 }} /> : <i className="bi bi-box-arrow-in-down" style={{ marginRight: 4 }} />}
                            {t('data_import_import')}
                        </button>
                    </span>
                }
            >
                <div style={{ color: '#555' }}>{file ? file.name : t('data_import_no_file')}</div>
                {busy && (
                    <div style={{ marginTop: 8 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, color: '#333' }}>
                            <span>
                                {progress
                                    ? t(busy === 'run' ? 'data_import_importing' : 'data_import_checking').replace('{sheet}', progress.sheet)
                                    : t('data_import_uploading')}
                            </span>
                            {progress && <span>{t('data_import_progress_rows').replace('{done}', progress.done.toLocaleString()).replace('{total}', progress.total.toLocaleString())}</span>}
                        </div>
                        <ProgressBar pct={progress && progress.total ? (progress.done / progress.total) * 100 : 0} tone="blue" hatched height={14} label="inside" />
                    </div>
                )}
                {result && (
                    <div style={{ marginTop: 6 }}>
                        <Flag tone={result === 'imported' ? 'green' : 'blue'} icon={result === 'imported' ? 'bi-check2-circle' : 'bi-eye'}>
                            {t(result === 'imported' ? 'data_import_done' : 'data_import_checked')}
                        </Flag>
                    </div>
                )}
            </DetailSection>

            {grid.length > 0 && (
                <DetailSection title={t(preview.length ? 'data_import_preview' : 'data_import_expected')}>
                    {!preview.length && <div style={{ color: '#555', marginBottom: 6 }}>{t('data_import_template_hint')}</div>}
                    {sheets.length > 0 && (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8, marginBottom: 10 }}>
                            {sheets.map(sheetCard)}
                        </div>
                    )}
                    <WorkbookGrid key={file?.name || 'template'} sheets={grid} showProblemColumn={preview.length > 0}
                        active={activeSheet} onActive={setActiveSheet} />
                </DetailSection>
            )}
        </div>
    );
}
