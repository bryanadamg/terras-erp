'use client';
import React, { useState } from 'react';
import { useUser } from '../../context/UserContext';
import RunOrdersList, { runTd, useRunOrders, useShortDates, type RunSummary } from './RunOrdersList';
import ModalWrapper from '../shared/ModalWrapper';
import { API_BASE } from '../shared/apiBase';
import { CodeChip, xpFont, CODE_FONT, StatusChip, XP_BTN, XPActionButton } from '../shared/xpTheme';
import { orDash, fmtQtyFixed } from '../shared/format';
import { lvSubTable, lvSubTh, lvSubTd, lvSubRow, Dash, lvBtn, lvInput } from '../shared/listViewTheme';
import { useToast } from '../shared/Toast';
import { errorDetail } from '../shared/apiError';


// ── Style helpers (theme-aware) ───────────────────────────────────────────────
const xpInput = (): React.CSSProperties => lvInput({ padding: '1px 4px', width: 'auto' });
const xpBtn = (): React.CSSProperties => lvBtn('default', { fontSize: 10, padding: '2px 8px' });

// ── Types ─────────────────────────────────────────────────────────────────────
interface CreateForm {
    substrate_qty: string;
    machine_name: string;
    temperature_c: string;
    speed_mpm: string;
    width_cm: string;
    overfeed_pct: string;
    operator_name: string;
    notes: string;
    input_batch_id_text: string;
}

interface CompleteForm {
    output_batch_number: string;
    actual_width_cm: string;
    actual_gsm: string;
    actual_shrinkage_pct: string;
}

interface Props {
    items: any[];
    /** Typed rather than bare `Function` so usePaginatedFetch accepts it. */
    authFetch: (url: string, options?: any) => Promise<Response>;
}

const EMPTY_CREATE: CreateForm = {
    substrate_qty: '', machine_name: '', temperature_c: '', speed_mpm: '',
    width_cm: '', overfeed_pct: '', operator_name: '', notes: '', input_batch_id_text: '',
};

const EMPTY_COMPLETE: CompleteForm = {
    output_batch_number: '', actual_width_cm: '', actual_gsm: '', actual_shrinkage_pct: '',
};

const fmtNum = (v: any, decimals = 2) => orDash(v, x => fmtQtyFixed(x, decimals));

/** One WO's setting runs, rolled up for its list row. */
interface SettingSummary extends RunSummary {
    /** The lot the last completed run put out — this WO's visible output. */
    outputLot: string | null;
}

const EMPTY_SUMMARY: SettingSummary = { runs: [], current: null, open: null, closed: 0, outputLot: null };

function summarize(runs: any[]): SettingSummary {
    if (!runs.length) return EMPTY_SUMMARY;
    const open = runs.find(r => r.status !== 'COMPLETED' && r.status !== 'CANCELLED') ?? null;
    const done = runs.filter(r => r.status === 'COMPLETED');
    return {
        runs,
        current: open ?? runs[runs.length - 1],
        open,
        closed: done.length,
        outputLot: done.length ? (done[done.length - 1].output_batch_number ?? null) : null,
    };
}

export default function SettingOrdersTab({ items, authFetch }: Props) {
    const { showToast } = useToast();
    const { hasPermission } = useUser();
    const canManage = hasPermission('setting_order.edit');
    const canStart = hasPermission('setting_order.start');
    const canComplete = hasPermission('setting_order.stop');

    const [createWo, setCreateWo] = useState<any | null>(null);
    // The work orders going through one machine at one setting. Non-null puts the
    // run panel in bulk mode (POST /setting-runs/bulk). No bath and so no group id:
    // these share a SETUP, not a vessel — cloth crosses a stenter one piece at a time.
    const [bulkWos, setBulkWos] = useState<any[] | null>(null);
    const [showCompleteModal, setShowCompleteModal] = useState<any | null>(null);
    const [createForm, setCreateForm] = useState<CreateForm>(EMPTY_CREATE);
    const [completeForm, setCompleteForm] = useState<CompleteForm>(EMPTY_COMPLETE);
    const [saving, setSaving] = useState(false);
    const [completing, setCompleting] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);

    const list = useRunOrders<SettingSummary>({
        centerTypes: ['SETTING'],
        runsPath: 'setting-runs',
        summarize,
        sortBy: { lot: sum => sum.outputLot },
        authFetch,
    });
    const { reloadRuns } = list;
    const { fmtDateTime } = useShortDates();

    // ── Create Run ────────────────────────────────────────────────────────────
    const handleOpenCreateRun = (wo: any) => {
        setCreateWo(wo);
        setBulkWos(null);
        setCreateForm(EMPTY_CREATE);
        setErrorMsg(null);
    };

    /** Set one machine up for several orders at once. */
    const handleOpenBulk = (wos: any[]) => {
        setCreateWo(wos[0]);
        setBulkWos(wos);
        setCreateForm({ ...EMPTY_CREATE, machine_name: wos[0].work_center_name || '' });
        setErrorMsg(null);
    };

    const handleCreateRun = async () => {
        if (!createWo) return;
        setSaving(true);
        setErrorMsg(null);
        try {
            const payload: any = {
                work_order_id: String(createWo.id),
                machine_name: createForm.machine_name.trim() || undefined,
                operator_name: createForm.operator_name.trim() || undefined,
                notes: createForm.notes.trim() || undefined,
                input_batch_id_text: createForm.input_batch_id_text.trim() || undefined,
            };
            // `substrate_qty` is required by the payload schema — fall back to the
            // WO's own qty, the way the dyeing side defaults it server-side.
            payload.substrate_qty = createForm.substrate_qty !== ''
                ? parseFloat(createForm.substrate_qty)
                : (createWo.qty ?? 0);
            if (createForm.temperature_c !== '') payload.temperature_c = parseFloat(createForm.temperature_c);
            if (createForm.speed_mpm !== '') payload.speed_mpm = parseFloat(createForm.speed_mpm);
            if (createForm.width_cm !== '') payload.width_cm = parseFloat(createForm.width_cm);
            if (createForm.overfeed_pct !== '') payload.overfeed_pct = parseFloat(createForm.overfeed_pct);

            if (bulkWos) {
                // Substrate and input lot are per-ORDER, so they are dropped here:
                // the backend defaults each run's load to its own work order's qty.
                delete payload.work_order_id;
                delete payload.substrate_qty;
                delete payload.input_batch_id_text;
                payload.work_order_ids = bulkWos.map(w => String(w.id));
            }
            const res = await authFetch(`${API_BASE}/setting-runs${bulkWos ? '/bulk' : ''}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setErrorMsg(err.detail || 'Failed to create run.');
            } else {
                setCreateWo(null);
                setBulkWos(null);
                setCreateForm(EMPTY_CREATE);
                list.clearSelection();
                reloadRuns();
            }
        } catch {
            setErrorMsg('Network error creating run.');
        } finally {
            setSaving(false);
        }
    };

    // ── Start Run ─────────────────────────────────────────────────────────────
    const handleStartRun = async (run: any) => {
        try {
            const res = await authFetch(`${API_BASE}/setting-runs/${run.id}/start`, { method: 'POST' });
            if (res.ok) reloadRuns();
            else showToast(await errorDetail(res, 'Could not start the run'), 'danger');
        } catch {
            showToast('Network error starting the run.', 'danger');
        }
    };

    // ── Complete Run ──────────────────────────────────────────────────────────
    const handleCompleteRun = async () => {
        if (!showCompleteModal) return;
        if (!completeForm.output_batch_number.trim()) return;
        setCompleting(true);
        setErrorMsg(null);
        try {
            const payload: any = { output_batch_number: completeForm.output_batch_number.trim() };
            if (completeForm.actual_width_cm !== '') payload.actual_width_cm = parseFloat(completeForm.actual_width_cm);
            if (completeForm.actual_gsm !== '') payload.actual_gsm = parseFloat(completeForm.actual_gsm);
            if (completeForm.actual_shrinkage_pct !== '') payload.actual_shrinkage_pct = parseFloat(completeForm.actual_shrinkage_pct);

            const res = await authFetch(`${API_BASE}/setting-runs/${showCompleteModal.id}/complete`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(payload),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setErrorMsg(err.detail || 'Failed to complete the run.');
            } else {
                setShowCompleteModal(null);
                setCompleteForm(EMPTY_COMPLETE);
                reloadRuns();
            }
        } catch {
            setErrorMsg('Network error completing the run.');
        } finally {
            setCompleting(false);
        }
    };

    const subTh = lvSubTh();
    const subTd = lvSubTd();

    const labelStyle: React.CSSProperties = {
        fontFamily: xpFont, fontSize: 10, color: '#000', display: 'block', marginBottom: 1,
    };

    const fieldRow = (label: string, field: keyof CreateForm, type = 'text', placeholder?: string) => (
        <div style={{ marginBottom: 6 }}>
            <label style={labelStyle}>{label}</label>
            <input
                type={type}
                style={{ ...xpInput(), width: '100%' }}
                value={createForm[field]}
                placeholder={placeholder}
                onChange={e => setCreateForm(f => ({ ...f, [field]: e.target.value }))}
            />
        </div>
    );

    // Set parameters against what came off the machine. Set vs actual width/GSM/shrinkage
    // is the whole point: this is the only place the two sit side by side.
    const renderRuns = (_wo: any, sum: SettingSummary) => (
        <div style={{ maxHeight: 240, overflow: 'auto' }}>
            <table style={{ ...lvSubTable(), border: 'none', minWidth: 940 }}>
                <thead>
                    <tr>
                        <th style={{ ...subTh, width: 34 }}>Run</th>
                        <th style={{ ...subTh, width: 92 }}>Machine</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }}>Substrate</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 52 }}>Temp</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 56 }}>Speed</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }} title="Width the machine was set to">Set W</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 56 }}>Overfeed</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }} title="Width measured off the machine">Act. W</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 56 }}>Act. GSM</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }}>Shrink %</th>
                        <th style={{ ...subTh, width: 78 }}>Status</th>
                        <th style={{ ...subTh, width: 110 }}>Output Lot</th>
                        <th style={{ ...subTh, width: 96 }}>Started</th>
                        <th style={{ ...subTh, width: 96 }}>Completed</th>
                        <th style={{ ...subTh, width: 30 }} />
                    </tr>
                </thead>
                <tbody>
                    {sum.runs.map((run: any, ri: number) => (
                        <tr key={run.id} style={lvSubRow(ri)}>
                            <td style={{ ...subTd, fontWeight: 'bold' }}>#{run.run_number}</td>
                            <td style={{ ...subTd, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={run.machine_name || undefined}>
                                {run.machine_name || <Dash />}
                            </td>
                            <td style={{ ...subTd, textAlign: 'right' }}>{fmtNum(run.substrate_qty)}</td>
                            <td style={{ ...subTd, textAlign: 'right' }}>{fmtNum(run.temperature_c, 1)}</td>
                            <td style={{ ...subTd, textAlign: 'right' }}>{fmtNum(run.speed_mpm, 1)}</td>
                            <td style={{ ...subTd, textAlign: 'right', color: '#666' }}>{fmtNum(run.width_cm, 1)}</td>
                            <td style={{ ...subTd, textAlign: 'right', color: '#666' }}>{fmtNum(run.overfeed_pct, 2)}</td>
                            <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtNum(run.actual_width_cm, 1)}</td>
                            <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtNum(run.actual_gsm, 2)}</td>
                            <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtNum(run.actual_shrinkage_pct, 2)}</td>
                            <td style={subTd}><StatusChip status={run.status || 'PENDING'} tint /></td>
                            <td style={{ ...subTd, fontFamily: CODE_FONT, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={run.output_batch_number || undefined}>
                                {run.output_batch_number || <Dash />}
                            </td>
                            <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.started_at)}</td>
                            <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.completed_at)}</td>
                            <td style={{ ...subTd, textAlign: 'right' }}>
                                {canStart && (!run.status || run.status === 'PENDING') && (
                                    <XPActionButton tone="primary" icon="bi-play-fill"
                                        title="Start this setting run"
                                        onClick={() => handleStartRun(run)}
                                    />
                                )}
                                {canComplete && run.status === 'IN_PROGRESS' && (
                                    <XPActionButton tone="success" icon="bi-check-lg"
                                        title="Complete this run and record the output lot"
                                        onClick={() => { setShowCompleteModal(run); setCompleteForm(EMPTY_COMPLETE); setErrorMsg(null); }}
                                    />
                                )}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );

    return (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, fontFamily: xpFont}}>
            <RunOrdersList
                list={list}
                tableId="setting-orders"
                noun="setting"
                icon="bi-thermometer-half"
                minWidth={1556}
                machineLabel="Machine"
                detailMachineLabel="Work Center"
                allMachines="All Machines"
                sharedAs="setup"
                productWidth="15%"
                machineWidth="11%"
                columns={[
                    { label: 'Setting', width: 108 },
                    { label: 'Width set / act', width: 92 },
                ]}
                cells={({ current: cur }) => (
                    <>
                        {/* Heat and speed off the current run — the two numbers that say
                            what the machine is actually doing to the cloth. */}
                        <td style={{ ...runTd, fontSize: 10, whiteSpace: 'nowrap' }}>
                            {cur && (cur.temperature_c != null || cur.speed_mpm != null) ? (
                                <span title="Set temperature and speed of the current run">
                                    {cur.temperature_c != null ? `${fmtNum(cur.temperature_c, 0)}°C` : '—'}
                                    <span style={{ color: '#aaa' }}> · </span>
                                    {cur.speed_mpm != null ? `${fmtNum(cur.speed_mpm, 1)} m/min` : '—'}
                                </span>
                            ) : <span style={{ color: '#bbb' }}>—</span>}
                        </td>
                        {/* Set width against measured width — the variance the setting
                            step exists to control. */}
                        <td style={{ ...runTd, fontSize: 10, whiteSpace: 'nowrap' }}>
                            {cur && (cur.width_cm != null || cur.actual_width_cm != null) ? (
                                <span title="Width the machine was set to, then the width measured off it">
                                    <span style={{ color: '#666' }}>{fmtNum(cur.width_cm, 1)}</span>
                                    <span style={{ color: '#aaa' }}> → </span>
                                    <strong>{fmtNum(cur.actual_width_cm, 1)}</strong>
                                </span>
                            ) : <span style={{ color: '#bbb' }}>—</span>}
                        </td>
                    </>
                )}
                runsLabel="Runs"
                runNoun={['run', 'runs']}
                closedWord="completed"
                lastColumn={{ label: 'Output Lot', sort: 'lot', width: 120 }}
                lastCell={sum => (
                    <td style={{ ...runTd, fontSize: 10, overflow: 'hidden' }} title={sum.outputLot || undefined}>
                        {sum.outputLot
                            ? <CodeChip code={sum.outputLot} tier={2} style={{ overflow: 'hidden', textOverflow: 'ellipsis' }} />
                            : <span style={{ color: '#bbb' }}>—</span>}
                    </td>
                )}
                groupActions={(wos, ticked) => canManage && (
                    <XPActionButton
                        tone="primary"
                        icon="bi-thermometer-half"
                        label={`Set Up Machine (${wos.length})`}
                        title={ticked
                            ? 'One machine, one setup — every ticked order takes these settings'
                            : 'One machine, one setup — every order in this group takes these settings. Tick rows to leave some out.'}
                        onClick={() => {
                            // A group of one shares nothing: hand it to the
                            // single-run panel, which is the same form.
                            if (wos.length < 2) {
                                handleOpenCreateRun(wos[0]);
                                return;
                            }
                            handleOpenBulk(wos);
                        }}
                    />
                )}
                rowActions={sum => (
                    <>
                        {/* Acts on the WO's open run; every run is reachable in the
                            expanded panel. Nothing shows when there is no run yet —
                            cutting one is a deliberate act, from the panel. */}
                        {canStart && sum.open && (!sum.open.status || sum.open.status === 'PENDING') && (
                            <XPActionButton tone="primary" icon="bi-play-fill"
                                title={`Start run #${sum.open.run_number}`}
                                onClick={() => handleStartRun(sum.open)}
                            />
                        )}
                        {canComplete && sum.open?.status === 'IN_PROGRESS' && (
                            <XPActionButton tone="success" icon="bi-check-lg"
                                title={`Complete run #${sum.open.run_number} and record the output lot`}
                                onClick={() => { setShowCompleteModal(sum.open); setCompleteForm(EMPTY_COMPLETE); setErrorMsg(null); }}
                            />
                        )}
                    </>
                )}
                onCreateRun={canManage ? handleOpenCreateRun : undefined}
                createTitle="Cut a setting run on this work order"
                runsTable={renderRuns}
            />

            {/* Create Run — modal rather than an inline strip: the list is one
                full-width table now, and a form wedged above it pushed every row
                off screen. */}
            {createWo && (
                <ModalWrapper
                    isOpen={!!createWo}
                    onClose={() => { setCreateWo(null); setBulkWos(null); setCreateForm(EMPTY_CREATE); setErrorMsg(null); }}
                    title={bulkWos
                        ? `Set Up Machine — ${bulkWos.length} work orders on ${createWo.work_center_name || 'one machine'}`
                        : `New Setting Run — ${createWo.code || createWo.name}`}
                    size="lg"
                    modeless
                    footer={<>
                        <button
                            className={XP_BTN}
                            onClick={handleCreateRun}
                            disabled={saving}
                            style={{ ...xpBtn(), padding: '3px 16px' }}
                        >
                            {saving ? 'Saving...' : bulkWos ? `Set Up ${bulkWos.length} Runs` : 'Create Run'}
                        </button>
                        <button
                            className={XP_BTN}
                            onClick={() => { setCreateWo(null); setBulkWos(null); setCreateForm(EMPTY_CREATE); setErrorMsg(null); }}
                            disabled={saving}
                            style={{ ...xpBtn(), padding: '3px 16px' }}
                        >
                            Cancel
                        </button>
                    </>}
                >
                    <div>
                        {errorMsg && (
                            <div style={{ background: '#fff3cd', border: '1px solid #ffc107', padding: '3px 8px', fontSize: 11, color: '#664d03', marginBottom: 6 }}>
                                {errorMsg}
                            </div>
                        )}
                        {/* Named rather than counted: a planner about to commit one
                            setup to four orders should see which four. */}
                        {bulkWos && (
                            <div style={{ border: '1px solid #aca899', background: '#f5f4ee', padding: '4px 6px', marginBottom: 6, fontSize: 10 }}>
                                <div style={{ fontWeight: 'bold', color: '#444', marginBottom: 2 }}>
                                    In this setup — {bulkWos.length} orders
                                </div>
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                    {bulkWos.map(w => (
                                        <CodeChip key={String(w.id)} code={`${w.code || w.name}`} tone="accent" />
                                    ))}
                                </div>
                                <div style={{ color: '#888', marginTop: 2 }}>
                                    Each run keeps its own load and output lot — only the machine
                                    settings below are shared.
                                </div>
                            </div>
                        )}
                        <div className="phone-stack" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0 12px' }}>
                            <div>
                                {/* Both are per-ORDER, so a shared setup has no single
                                    answer for either. */}
                                {!bulkWos && fieldRow('Input Lot', 'input_batch_id_text')}
                                {!bulkWos && fieldRow('Substrate Qty', 'substrate_qty', 'number', createWo.qty != null ? `WO qty ${createWo.qty}` : undefined)}
                                {fieldRow('Machine Name', 'machine_name', 'text', createWo.work_center_name || undefined)}
                            </div>
                            <div>
                                {fieldRow('Temperature (C)', 'temperature_c', 'number')}
                                {fieldRow('Speed (m/min)', 'speed_mpm', 'number')}
                                {fieldRow('Width (cm)', 'width_cm', 'number')}
                            </div>
                            <div>
                                {fieldRow('Overfeed (%)', 'overfeed_pct', 'number')}
                                {fieldRow('Operator Name', 'operator_name')}
                                <div style={{ marginBottom: 6 }}>
                                    <label style={labelStyle}>Notes</label>
                                    <textarea
                                        style={{ ...xpInput(), height: 38, width: '100%', resize: 'vertical', padding: '2px 4px'}}
                                        value={createForm.notes}
                                        onChange={e => setCreateForm(f => ({ ...f, notes: e.target.value }))}
                                    />
                                </div>
                            </div>
                        </div>
                    </div>
                </ModalWrapper>
            )}

            {/* Complete Modal — the output lot and what was measured off the machine. */}
            {showCompleteModal && (
                <ModalWrapper
                    isOpen={!!showCompleteModal}
                    onClose={() => { setShowCompleteModal(null); setErrorMsg(null); }}
                    title={`Complete Setting Run #${showCompleteModal.run_number ?? showCompleteModal.id}`}
                    size="sm"
                    modeless
                    footer={
                        <>
                            <button
                                className={XP_BTN}
                                onClick={handleCompleteRun}
                                disabled={completing || !completeForm.output_batch_number.trim()}
                                style={{
                                    ...xpBtn(),
                                    background: !completeForm.output_batch_number.trim()
                                        ? '#d4d0c8'
                                        : 'linear-gradient(to bottom, #b0e8b0, #70c870)',
                                    borderColor: '#0a3e0a #1a5e1a #1a5e1a #0a3e0a',
                                    color: !completeForm.output_batch_number.trim() ? '#888' : '#004000',
                                    opacity: completing ? 0.7 : 1,
                                }}
                            >
                                {completing ? 'Completing...' : 'Complete Run'}
                            </button>
                            <button className={XP_BTN} onClick={() => { setShowCompleteModal(null); setErrorMsg(null); }} style={xpBtn()}>
                                Cancel
                            </button>
                        </>
                    }
                >
                    {errorMsg && (
                        <div style={{ background: '#fff3cd', border: '1px solid #ffc107', padding: '3px 8px', fontSize: 11, color: '#664d03', marginBottom: 6 }}>
                            {errorMsg}
                        </div>
                    )}
                    {/* Output lot number — required */}
                    <div style={{ marginBottom: 8 }}>
                        <label style={labelStyle}>
                            Output Lot Number <span style={{ color: '#c00'}}>*</span>
                        </label>
                        <input
                            type="text"
                            autoFocus
                            style={{ ...xpInput(), width: '100%' }}
                            value={completeForm.output_batch_number}
                            onChange={e => setCompleteForm(f => ({ ...f, output_batch_number: e.target.value }))}
                        />
                    </div>
                    <div className="phone-stack" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0 8px' }}>
                        <div>
                            <label style={labelStyle}>Actual Width (cm)</label>
                            <input
                                type="number"
                                style={{ ...xpInput(), width: '100%' }}
                                value={completeForm.actual_width_cm}
                                onChange={e => setCompleteForm(f => ({ ...f, actual_width_cm: e.target.value }))}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Actual GSM</label>
                            <input
                                type="number"
                                style={{ ...xpInput(), width: '100%' }}
                                value={completeForm.actual_gsm}
                                onChange={e => setCompleteForm(f => ({ ...f, actual_gsm: e.target.value }))}
                            />
                        </div>
                        <div>
                            <label style={labelStyle}>Actual Shrinkage (%)</label>
                            <input
                                type="number"
                                style={{ ...xpInput(), width: '100%' }}
                                value={completeForm.actual_shrinkage_pct}
                                onChange={e => setCompleteForm(f => ({ ...f, actual_shrinkage_pct: e.target.value }))}
                            />
                        </div>
                    </div>
                </ModalWrapper>
            )}
        </div>
    );
}
