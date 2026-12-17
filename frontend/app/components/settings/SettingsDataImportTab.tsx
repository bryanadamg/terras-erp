'use client';

// Settings → Data Import: the client checks, then imports, the legacy migration
// workbook Bryan generates from the newest legacy backup (suppliers, raw items,
// opening stock, optional finished-goods items). The server is the authority on
// what each sheet would do — this tab only uploads, lists sheets and shows the
// report. Import is insert-only and safe to repeat (see services/data_import_service).

import { useState } from 'react';
import { useData } from '../../context/DataContext';
import { useLanguage } from '../../context/LanguageContext';
import { useConfirm } from '../../context/ConfirmContext';
import { useToast } from '../shared/Toast';
import { API_BASE } from '../shared/apiBase';
import { saveResponse } from '../shared/download';
import { xpBtn, XP_BTN, xpFont } from '../shared/xpTheme';
import { lvTh, lvThead, lvTdRuled } from '../shared/listViewTheme';
import { Flag } from './settingsParts';
import { DetailSection, Callout } from '@bryanadamg/terras-ui/components/MasterDetail';

type Problem = { row: number | null; key: string | null; reason: string };
type SheetReport = { title: string; rows: number; selected: boolean; counts: Record<string, number>; problems: Problem[] };

const PROBLEM_CAP = 200;
// Stock reports posted/unchanged; master sheets report created/matched.
const fresh = (s: SheetReport) => s.counts.created ?? s.counts.posted ?? 0;
const existing = (s: SheetReport) => s.counts.matched ?? s.counts.unchanged ?? 0;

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

    const downloadTemplate = async () => {
        try {
            const res = await authFetch(`${API_BASE}/data-import/template`);
            if (!res.ok) throw new Error(res.statusText);
            await saveResponse(res, 'terras-data-import-template.xlsx');
        } catch (e: any) {
            showToast(e.message || 'Download failed', 'danger');
        }
    };

    const post = async (endpoint: 'check' | 'run', f: File, chosen?: Set<string>): Promise<SheetReport[]> => {
        const body = new FormData();
        body.append('file', f);
        if (chosen) body.append('sheets', Array.from(chosen).join(','));
        const res = await authFetch(`${API_BASE}/data-import/${endpoint}`, { method: 'POST', body });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.detail || res.statusText);
        return data.sheets || [];
    };

    const run = async (endpoint: 'check' | 'run', f: File, chosen?: Set<string>) => {
        setBusy(endpoint);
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
        }
    };

    const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
        const f = e.target.files?.[0];
        e.target.value = '';
        if (!f) return;
        setFile(f);
        setSheets([]);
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
                {result && (
                    <div style={{ marginTop: 6 }}>
                        <Flag tone={result === 'imported' ? 'green' : 'blue'} icon={result === 'imported' ? 'bi-check2-circle' : 'bi-eye'}>
                            {t(result === 'imported' ? 'data_import_done' : 'data_import_checked')}
                        </Flag>
                    </div>
                )}
            </DetailSection>

            {sheets.length > 0 && (
                <DetailSection title={t('data_import_sheets')}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead style={lvThead()}>
                            <tr>
                                <th style={{ ...lvTh(), width: 28 }} />
                                <th style={lvTh()}>{t('data_import_sheet')}</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>{t('data_import_rows')}</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>{t(result === 'imported' ? 'data_import_added' : 'data_import_new')}</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>{t('data_import_existing')}</th>
                                <th style={{ ...lvTh(), textAlign: 'right' }}>{t('data_import_problems')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {sheets.map(s => (
                                <tr key={s.title} style={{ opacity: blocked(s) ? 0.55 : 1 }}>
                                    <td style={lvTdRuled()}>
                                        <input type="checkbox" checked={ticked.has(s.title)} disabled={blocked(s) || !!busy}
                                            onChange={() => toggle(s.title)} />
                                    </td>
                                    <td style={lvTdRuled()}>{s.title}</td>
                                    <td style={lvTdRuled({ textAlign: 'right' })}>{s.rows}</td>
                                    <td style={lvTdRuled({ textAlign: 'right' })}>{s.selected ? fresh(s) : '—'}</td>
                                    <td style={lvTdRuled({ textAlign: 'right' })}>{s.selected ? existing(s) : '—'}</td>
                                    <td style={lvTdRuled({ textAlign: 'right', color: s.problems.length ? '#b54708' : undefined })}>
                                        {blocked(s) ? s.problems[0]?.reason : s.problems.length}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </DetailSection>
            )}

            {sheets.filter(s => !blocked(s) && s.problems.length > 0).map(s => (
                <DetailSection key={s.title} title={`${s.title} — ${t('data_import_problems')} (${s.problems.length})`}>
                    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead style={lvThead()}>
                            <tr>
                                <th style={{ ...lvTh(), width: 60 }}>{t('data_import_row')}</th>
                                <th style={{ ...lvTh(), width: 220 }}>{t('data_import_key')}</th>
                                <th style={lvTh()}>{t('data_import_reason')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {s.problems.slice(0, PROBLEM_CAP).map((p, i) => (
                                <tr key={i}>
                                    <td style={lvTdRuled()}>{p.row ?? '—'}</td>
                                    <td style={lvTdRuled()}>{p.key ?? '—'}</td>
                                    <td style={lvTdRuled()}>{p.reason}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                    {s.problems.length > PROBLEM_CAP && (
                        <div style={{ marginTop: 4, color: '#777' }}>
                            {t('data_import_more').replace('{n}', String(s.problems.length - PROBLEM_CAP))}
                        </div>
                    )}
                </DetailSection>
            ))}
        </div>
    );
}
