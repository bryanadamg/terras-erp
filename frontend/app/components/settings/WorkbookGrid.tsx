'use client';

// A read-only spreadsheet view of the Data Import workbook: column letters, row
// numbers, the header row, and sheet tabs along the bottom like Excel. Rows the
// check refused are tinted red with the reason beside them; required headers are
// tinted as in the template. With no rows it shows the empty template's layout.

import { useState } from 'react';
import { xpFont } from '../shared/xpTheme';
import { useLanguage } from '../../context/LanguageContext';

export type GridColumn = { header: string; required: boolean; note: string };
export type GridSheet = {
    title: string;
    header: (string | null)[];
    rows: { n: number; cells: (string | null)[] }[];
    total: number;
    columns?: GridColumn[];          // the expected columns, for required/notes
    problems?: Map<number, string[]>; // Excel row → reasons
    sheetProblem?: string;           // e.g. a missing required column
};

const LINE = '#d4d4d4';
const HEAD_BG = '#f0f0f0';
const REQUIRED_BG = '#fff2cc';
const BAD_BG = '#fde8e8';
const EMPTY_ROWS = 40;  // the scroll pane clips what the panel has no room for

const letter = (i: number): string => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + (i % 26));

const cell = (extra: React.CSSProperties = {}): React.CSSProperties => ({
    border: `1px solid ${LINE}`, padding: '1px 6px', height: 20, whiteSpace: 'nowrap',
    overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 260, background: '#fff', ...extra,
});
const gutter = (extra: React.CSSProperties = {}): React.CSSProperties =>
    cell({ background: HEAD_BG, color: '#666', textAlign: 'center', minWidth: 36, position: 'sticky', left: 0, zIndex: 1, ...extra });

export default function WorkbookGrid({ sheets, showProblemColumn, active: shown, onActive }: {
    sheets: GridSheet[];
    showProblemColumn?: boolean;
    /** Controlled sheet index, when something outside (the summary cards) picks it. */
    active?: number;
    onActive?: (i: number) => void;
}) {
    const { t } = useLanguage();
    const [own, setOwn] = useState(0);
    const active = shown ?? own;
    const setActive = onActive ?? setOwn;
    const sheet = sheets[Math.min(active, sheets.length - 1)];
    if (!sheet) return null;
    const width = Math.max(sheet.header.length, ...sheet.rows.map(r => r.cells.length));
    const cols = Array.from({ length: width }, (_, i) => i);
    const spec = new Map((sheet.columns || []).map(c => [c.header.toLowerCase(), c]));
    const colOf = (h: string | null) => (h ? spec.get(h.toLowerCase()) : undefined);
    const lastRow = sheet.rows.length ? sheet.rows[sheet.rows.length - 1].n : 1;
    const blanks = sheet.rows.length ? 0 : EMPTY_ROWS;
    const problemCount = (s: GridSheet) => (s.problems ? s.problems.size : 0) + (s.sheetProblem ? 1 : 0);

    return (
        <div style={{ border: `1px solid #a0a0a0`, fontFamily: xpFont, fontSize: 11, display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            {sheet.sheetProblem && (
                <div style={{ background: BAD_BG, color: '#b42318', padding: '4px 8px', borderBottom: `1px solid ${LINE}` }}>
                    <i className="bi bi-exclamation-triangle" style={{ marginRight: 4 }} />{sheet.sheetProblem}
                </div>
            )}
            <div style={{ overflow: 'auto', flex: 1, minHeight: 200, background: '#fff' }}>
                <table data-no-cards style={{ borderCollapse: 'collapse', tableLayout: 'auto' }}>
                    <thead style={{ position: 'sticky', top: 0, zIndex: 2 }}>
                        <tr>
                            <th style={gutter({ zIndex: 3 })} />
                            {cols.map(i => <th key={i} style={cell({ background: HEAD_BG, color: '#666', fontWeight: 'normal', textAlign: 'center', minWidth: 80 })}>{letter(i)}</th>)}
                            {showProblemColumn && <th style={cell({ background: HEAD_BG, color: '#666', fontWeight: 'normal', minWidth: 200 })} />}
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td style={gutter()}>1</td>
                            {cols.map(i => {
                                const h = sheet.header[i] ?? null;
                                const c = colOf(h);
                                return (
                                    <td key={i} title={c?.note || undefined} style={cell({ fontWeight: 'bold', background: c?.required ? REQUIRED_BG : '#fff', cursor: c?.note ? 'help' : undefined })}>
                                        {h}{c?.required && <span style={{ color: '#b42318' }}> *</span>}
                                    </td>
                                );
                            })}
                            {showProblemColumn && <td style={cell({ fontWeight: 'bold', color: '#b42318' })}>{t('data_import_check')}</td>}
                        </tr>
                        {sheet.rows.map(r => {
                            const bad = sheet.problems?.get(r.n);
                            return (
                                <tr key={r.n} title={bad?.join('\n')}>
                                    <td style={gutter(bad ? { background: '#f8c9c9', color: '#b42318', fontWeight: 'bold' } : {})}>{r.n}</td>
                                    {cols.map(i => <td key={i} style={cell(bad ? { background: BAD_BG } : {})}>{r.cells[i] ?? ''}</td>)}
                                    {showProblemColumn && (
                                        <td style={cell({ color: bad ? '#b42318' : '#2e7d32', maxWidth: 420 })}>
                                            {bad ? bad.join('; ') : <i className="bi bi-check2" />}
                                        </td>
                                    )}
                                </tr>
                            );
                        })}
                        {Array.from({ length: blanks }, (_, k) => (
                            <tr key={`blank${k}`}>
                                <td style={gutter()}>{lastRow + 1 + k}</td>
                                {cols.map(i => <td key={i} style={cell()} />)}
                                {showProblemColumn && <td style={cell()} />}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            <div style={{ display: 'flex', alignItems: 'stretch', background: HEAD_BG, borderTop: `1px solid #a0a0a0`, overflowX: 'auto' }}>
                {sheets.map((s, i) => {
                    const on = s === sheet;
                    const n = problemCount(s);
                    return (
                        <button key={s.title} type="button" onClick={() => setActive(i)} style={{
                            fontFamily: xpFont, fontSize: 11, padding: '3px 12px', border: 'none', borderRight: `1px solid ${LINE}`,
                            background: on ? '#fff' : 'transparent', color: on ? '#1e6b3a' : '#333',
                            fontWeight: on ? 'bold' : 'normal', borderBottom: on ? '2px solid #1e6b3a' : '2px solid transparent', whiteSpace: 'nowrap',
                        }}>
                            {s.title}
                            {n > 0 && <span style={{ marginLeft: 6, background: '#b42318', color: '#fff', borderRadius: 8, padding: '0 5px', fontSize: 9 }}>{n}</span>}
                        </button>
                    );
                })}
                <span style={{ marginLeft: 'auto', padding: '3px 8px', color: '#666', whiteSpace: 'nowrap' }}>
                    {sheet.total > sheet.rows.length
                        ? t('data_import_rows_shown').replace('{shown}', String(sheet.rows.length)).replace('{total}', String(sheet.total))
                        : t('data_import_rows_n').replace('{n}', String(sheet.total))}
                </span>
            </div>
        </div>
    );
}
