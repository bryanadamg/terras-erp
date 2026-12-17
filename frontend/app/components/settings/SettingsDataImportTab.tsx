'use client';

// Settings → Data Import: the client fills the template (or the migration workbook
// Bryan generates from the newest legacy backup), checks it, then imports the
// sheets they tick. The server is the authority on what each sheet would do — this
// tab uploads, follows the streamed progress, and shows the workbook as a
// spreadsheet with each refused row marked. Import is insert-only and safe to
// repeat (see services/data_import_service).

import { useEffect, useMemo, useState } from 'react';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useToast } from '../shared/Toast';
import { API_BASE } from '../shared/apiBase';
import { saveResponse } from '../shared/download';
import { xpBtn, XP_BTN, xpFont, ProgressBar, familyTint } from '../shared/xpTheme';
import { Flag } from './settingsParts';
import SettingsPanel from './SettingsPanel';
import WorkbookGrid, { GridColumn, GridSheet } from './WorkbookGrid';

type Problem = { row: number | null; key: string | null; reason: string };
type SheetReport = { title: string; rows: number; selected: boolean; counts: Record<string, number>; problems: Problem[] };
type SheetSpec = { title: string; columns: GridColumn[] };
type Preview = { title: string; header: (string | null)[]; rows: { n: number; cells: (string | null)[] }[]; total: number };
type Progress = { done: number; total: number; sheet: string };

// Stock reports posted/unchanged; master sheets report created/matched.
const fresh = (s: SheetReport) => s.counts.created ?? s.counts.posted ?? 0;
const existing = (s: SheetReport) => s.counts.matched ?? s.counts.unchanged ?? 0;
const kb = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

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
    const [progress, setProgress] = useState<Progress | null>(null);
    const [result, setResult] = useState<'' | 'checked' | 'imported'>('');
    const [spec, setSpec] = useState<SheetSpec[]>([]);
    const [preview, setPreview] = useState<Preview[]>([]);
    const [activeSheet, setActiveSheet] = useState(0);
    const [dragging, setDragging] = useState(false);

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
        // Same order as the cards above (the order sheets import in).
        const order = (title: string) => { const i = sheets.findIndex(s => s.title === title); return i < 0 ? sheets.length : i; };
        return [...preview].sort((a, b) => order(a.title) - order(b.title)).map(p => {
            const problems = new Map<number, string[]>();
            const loose: string[] = [];
            for (const x of report.get(p.title)?.problems || []) {
                if (x.row == null) loose.push(x.key ? `${x.key}: ${x.reason}` : x.reason);
                else problems.set(x.row, [...(problems.get(x.row) || []), x.reason]);
            }
            return { ...p, columns: cols.get(p.title), problems, sheetProblem: loose.join('; ') || undefined };
        });
    }, [spec, preview, sheets]);

    const run = async (endpoint: 'check' | 'run', f: File, chosen?: Set<string>) => {
        setBusy(endpoint);
        setProgress(null);
        try {
            const body = new FormData();
            body.append('file', f);
            if (chosen) body.append('sheets', Array.from(chosen).join(','));
            const res = await authFetch(`${API_BASE}/data-import/${endpoint}?stream=true`, { method: 'POST', body });
            if (!res.ok) {
                const data = await res.json().catch(() => ({}));
                throw new Error(data.detail || res.statusText);
            }
            const report = await readStream(res, setProgress);
            setPreview(report.preview || []);
            setSheets(report.sheets || []);
            if (!chosen) setTicked(new Set((report.sheets || []).filter((s: SheetReport) => s.selected).map((s: SheetReport) => s.title)));
            setResult(endpoint === 'run' ? 'imported' : 'checked');
            showToast(t(endpoint === 'run' ? 'data_import_done' : 'data_import_checked'), 'success');
        } catch (e: any) {
            showToast(e.message || 'Import failed', 'danger');
        } finally {
            setBusy('');
            setProgress(null);
        }
    };

    const load = (f: File | undefined) => {
        if (!f || busy) return;
        if (!f.name.toLowerCase().endsWith('.xlsx')) {
            showToast(t('data_import_xlsx_only'), 'danger');
            return;
        }
        setFile(f);
        setSheets([]);
        setPreview([]);
        setResult('');
        setActiveSheet(0);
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

    // A sheet the server refuses outright reports itself unselected with a row-less
    // problem; it can't be ticked.
    const blocked = (s: SheetReport) => !s.selected && s.problems.some(p => p.row === null && p.key === null);
    const gridIndex = (title: string) => Math.max(0, grid.findIndex(g => g.title === title));
    const sum = (f: (s: SheetReport) => number) => sheets.filter(s => s.selected).reduce((a, s) => a + f(s), 0);

    // ── The four steps, each holding its own action ────────────────────────────
    const stepDone = [false, !!file, !!result, result === 'imported'];
    const current = !file ? 1 : !result ? 2 : result === 'checked' ? 3 : -1;
    const btn = (primary = false) => xpBtn({ padding: '2px 10px', ...(primary ? { fontWeight: 'bold' } : {}) });
    const spin = <span className="spinner-border spinner-border-sm" style={{ marginRight: 4, width: 10, height: 10 }} />;
    const steps: { title: string; sub: React.ReactNode; action: React.ReactNode }[] = [
        {
            title: t('data_import_step_template'),
            sub: t('data_import_step_template_sub'),
            action: (
                <button type="button" className={XP_BTN} style={btn()} onClick={downloadTemplate}>
                    <i className="bi bi-file-earmark-excel" style={{ marginRight: 4, color: '#1e6b3a' }} />{t('data_import_template')}
                </button>
            ),
        },
        {
            title: t('data_import_step_workbook'),
            sub: file ? <><b>{file.name}</b> · {kb(file.size)}</> : t('data_import_step_workbook_sub'),
            action: (
                <label className={XP_BTN} style={{ ...btn(current === 1), marginBottom: 0, cursor: busy ? 'default' : 'pointer' }}>
                    <i className="bi bi-folder2-open" style={{ marginRight: 4 }} />{t(file ? 'data_import_choose_other' : 'data_import_choose_file')}
                    <input type="file" accept=".xlsx" hidden disabled={!!busy}
                        onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; load(f); }} />
                </label>
            ),
        },
        {
            title: t('data_import_step_check'),
            sub: result ? <>{sum(fresh).toLocaleString()} {t('data_import_new').toLowerCase()} · {sum(existing).toLocaleString()} {t('data_import_existing').toLowerCase()} · <span style={{ color: sum(s => s.problems.length) ? '#b42318' : undefined }}>{sum(s => s.problems.length).toLocaleString()} {t('data_import_problems').toLowerCase()}</span></>
                : t('data_import_step_check_sub'),
            action: (
                <button type="button" className={XP_BTN} style={btn()} disabled={!file || !!busy || ticked.size === 0}
                    onClick={() => file && run('check', file, ticked)}>
                    {busy === 'check' ? spin : <i className="bi bi-search" style={{ marginRight: 4 }} />}{t(result ? 'data_import_recheck' : 'data_import_check')}
                </button>
            ),
        },
        {
            title: t('data_import_step_import'),
            sub: result === 'imported' ? t('data_import_done')
                : t('data_import_step_import_sub').replace('{n}', String(ticked.size)).replace('{m}', String(sheets.length)),
            action: (
                <button type="button" className={XP_BTN} style={btn(current === 3)}
                    disabled={!file || !!busy || ticked.size === 0 || result !== 'checked'} onClick={onImport}>
                    {busy === 'run' ? spin : <i className="bi bi-box-arrow-in-down" style={{ marginRight: 4 }} />}{t('data_import_import')}
                </button>
            ),
        },
    ];

    const stepTile = (s: typeof steps[number], i: number) => {
        const done = stepDone[i];
        const on = current === i;
        const tone = familyTint(done ? 'green' : on ? 'blue' : 'gray');
        return (
            <div key={i} style={{
                display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 12px', background: on ? '#f3f7fe' : '#fff',
                border: `1px solid ${on ? '#3a6fc4' : '#d8d4c8'}`, borderRadius: 6, boxShadow: on ? '0 0 0 1px #3a6fc4' : '0 1px 2px rgba(0,0,0,.06)',
            }}>
                <span style={{
                    flexShrink: 0, width: 26, height: 26, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: tone.background, border: `1px solid ${tone.borderColor}`, color: tone.color, fontWeight: 'bold', fontSize: 12,
                }}>
                    {done ? <i className="bi bi-check-lg" /> : i + 1}
                </span>
                <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div>
                        <div style={{ fontWeight: 'bold', fontSize: 12 }}>{s.title}</div>
                        <div style={{ color: '#666', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.sub}</div>
                    </div>
                    <div>{s.action}</div>
                </div>
            </div>
        );
    };

    // One card per sheet: tick it to import, click it to open it in the grid below.
    const sheetCard = (s: SheetReport) => {
        const on = grid[activeSheet]?.title === s.title;
        const n = { new: fresh(s), have: existing(s), bad: s.problems.length };
        const total = Math.max(1, n.new + n.have + n.bad);
        return (
            <div key={s.title} onClick={() => setActiveSheet(gridIndex(s.title))} style={{
                border: `1px solid ${on ? '#1e6b3a' : '#d8d4c8'}`, boxShadow: on ? '0 0 0 1px #1e6b3a' : '0 1px 2px rgba(0,0,0,.06)',
                background: '#fff', borderRadius: 6, padding: '8px 10px', cursor: 'pointer', opacity: blocked(s) ? 0.6 : 1,
            }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <input type="checkbox" checked={ticked.has(s.title)} disabled={blocked(s) || !!busy}
                        onClick={e => e.stopPropagation()} onChange={() => toggle(s.title)} />
                    <i className="bi bi-file-earmark-spreadsheet" style={{ color: '#1e6b3a' }} />
                    <b style={{ flex: 1 }}>{s.title}</b>
                    <span style={{ color: '#666' }}>{t('data_import_rows_n').replace('{n}', s.rows.toLocaleString())}</span>
                </div>
                {s.selected && !blocked(s) && (
                    <ProgressBar pct={(n.new / total) * 100} tone="green" secondaryPct={(n.have / total) * 100} secondaryTone="gray"
                        tertiaryPct={(n.bad / total) * 100} tertiaryTone="red" height={5} style={{ margin: '7px 0' }} />
                )}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: s.selected ? 0 : 7 }}>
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

    const pct = progress && progress.total ? (progress.done / progress.total) * 100 : 0;

    return (
        <div
            onDragOver={e => { e.preventDefault(); if (!busy) setDragging(true); }}
            onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
            onDrop={e => { e.preventDefault(); setDragging(false); load(e.dataTransfer.files?.[0]); }}
            style={{
                padding: 16, display: 'flex', flexDirection: 'column', gap: 12, fontFamily: xpFont, fontSize: 11,
                // Exactly the tab's height: the grid scrolls inside its own pane, so its
                // sheet tabs stay on screen (the page only scrolls on a very short window).
                height: '100%', boxSizing: 'border-box', position: 'relative',
            }}
        >
            <div style={{ flexShrink: 0 }}>
                <SettingsPanel icon="bi-file-earmark-arrow-up" title={t('data_import')}
                    right={result && <Flag tone={result === 'imported' ? 'green' : 'blue'} icon={result === 'imported' ? 'bi-check2-circle' : 'bi-eye'}>
                        {t(result === 'imported' ? 'data_import_done' : 'data_import_checked')}
                    </Flag>}>
                    <div style={{ color: '#555', marginBottom: 10 }}>{t('data_import_intro')}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10 }}>
                        {steps.map(stepTile)}
                    </div>
                    {busy && (
                        <div style={{ marginTop: 12 }}>
                            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4, color: '#333' }}>
                                <span>
                                    <i className={`bi ${busy === 'run' ? 'bi-box-arrow-in-down' : 'bi-search'}`} style={{ marginRight: 4 }} />
                                    {progress
                                        ? t(busy === 'run' ? 'data_import_importing' : 'data_import_checking').replace('{sheet}', progress.sheet)
                                        : t('data_import_uploading')}
                                </span>
                                {progress && <span>{t('data_import_progress_rows').replace('{done}', progress.done.toLocaleString()).replace('{total}', progress.total.toLocaleString())}</span>}
                            </div>
                            <ProgressBar pct={pct} tone="blue" hatched height={14} label="inside" />
                        </div>
                    )}
                </SettingsPanel>
            </div>

            {grid.length > 0 && (
                <div style={{ flex: 1, minHeight: 360, display: 'flex', flexDirection: 'column' }}>
                    <SettingsPanel fill icon="bi-grid-3x3" title={t(preview.length ? 'data_import_preview' : 'data_import_expected')}>
                        {!preview.length && <div style={{ color: '#555', marginBottom: 8 }}>{t('data_import_template_hint')}</div>}
                        {sheets.length > 0 && (
                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: 8, marginBottom: 10, flexShrink: 0 }}>
                                {sheets.map(sheetCard)}
                            </div>
                        )}
                        <WorkbookGrid key={file?.name || 'template'} sheets={grid} showProblemColumn={preview.length > 0}
                            active={activeSheet} onActive={setActiveSheet} />
                    </SettingsPanel>
                </div>
            )}

            {dragging && (
                <div style={{
                    position: 'absolute', inset: 8, border: '2px dashed #3a6fc4', borderRadius: 8, background: 'rgba(58,111,196,.08)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', pointerEvents: 'none', zIndex: 5,
                    fontSize: 14, fontWeight: 'bold', color: '#3a6fc4',
                }}>
                    <i className="bi bi-file-earmark-arrow-down" style={{ marginRight: 8, fontSize: 20 }} />{t('data_import_drop')}
                </div>
            )}
        </div>
    );
}
