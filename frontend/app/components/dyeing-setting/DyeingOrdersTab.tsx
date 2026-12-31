'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { xpFont, CHIP_RADIUS, XP_BTN, CodeChip, StatusChip, XPActionButton, FORM_SECTION_BLUE } from '../shared/xpTheme';
import { lvSubTable, lvSubTh, lvSubTd, lvSubRow, Dash, lvBtn, lvInput } from '../shared/listViewTheme';
import ModalWrapper from '../shared/ModalWrapper';
import { TintCard } from '../shared/RequestDetailPanel';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import DoseSheet, { fmtDose, doseUnitFor, type DosePreview } from '../shared/DoseSheet';
import { speedPresets, presetFor } from '../shared/dyeingSpeed';
import { API_BASE } from '../shared/apiBase';
import { useDyeRecipeSearch, recipeToOption } from '../shared/useEntitySearch';
import SearchableSelect from '@bryanadamg/terras-ui/components/Combobox';
import RunOrdersList, { runTd, useRunOrders, useShortDates, type RunSummary } from './RunOrdersList';
import DyeRecipePrintView from './DyeRecipePrintView';
import type { KartuCelupBath } from '../shared/printTemplate/doctypes/dyeRecipe';

const SHADE_COLORS: Record<string, { bg: string; color: string }> = {
    PASS: { bg: '#d4edda', color: '#155724' },
    FAIL: { bg: '#f8d7da', color: '#721c24' },
    REWORK: { bg: '#ffeeba', color: '#856404' },
};
/** Worst-first: a WO with one FAIL bath is a FAIL row, whatever the others say. */
const SHADE_RANK = ['FAIL', 'REWORK', 'PASS'];

const makeInput = (): React.CSSProperties =>
    lvInput({ padding: '1px 4px', width: 'auto' });
const makeBtn = (): React.CSSProperties =>
    lvBtn('default', { fontSize: 10, padding: '2px 8px' });
const makePrimaryBtn = (): React.CSSProperties =>
    lvBtn('primary', { fontSize: 10, padding: '2px 8px' });

/** Cutting an extra bath by hand. Runs are normally auto-created with the WO.
 *
 *  No customer / artikel / PO / order-qty / colour / lot / machine fields: those
 *  columns are gone (migration a7c9e1b3d5f8). Every one of them restated the
 *  SO -> MO -> WO chain the run hangs off, or the MO's colour attributes, or the
 *  output lot — and in 12 runs of real use not one was ever filled in. The machine
 *  is the WO's work center. */
interface CreateForm {
    recipe_id: string;
    substrate_qty: string;
    input_batch_id: string;
    liquor_ratio: string;
    volume_air_liters: string;
    /** Ropes this load runs on, and yards per minute per rope. Half the dyeing
     *  monitor's rate each. Typed here because the whole bath setup is configured
     *  on the run — the WO form carries no dyeing fields at all. */
    lines: string;
    yards_per_min: string;
    machine_speed: string;
    machine_pressure: string;
    temperature_c: string;
    duration_min: string;
    operator_name: string;
    notes: string;
}

/** The QC entry, and nothing else.
 *
 *  The bath lives here: volume, rope count, speed, load and the chemicals actually
 *  weighed are all configured on the run, on this tab. The work order log records
 *  kg of output and nothing else — a dyeing WO is cut with the same fields as any
 *  other. The shade result is separate again, a different person at a later moment.
 *
 *  No output lot field either: the dyed lot is minted once, by that production log,
 *  and the run adopts it (backend `add_mo_completion`).
 */
interface CompleteForm {
    shade_result: string;
    shade_notes: string;
}

interface DyeingOrdersTabProps {
    items: any[];
    /** Typed rather than bare `Function` so usePaginatedFetch accepts it. */
    authFetch: (url: string, options?: any) => Promise<Response>;
}

const emptyCreateForm: CreateForm = {
    recipe_id: '', substrate_qty: '', input_batch_id: '', liquor_ratio: '',
    volume_air_liters: '', lines: '', yards_per_min: '', machine_speed: '',
    machine_pressure: '', temperature_c: '', duration_min: '', operator_name: '',
    notes: '',
};

/** The run's dose sheet, as typed. Rows come from the run's frozen
 *  `DyeingRunChemical` snapshot — the weights the operator was told — and only the
 *  actual moves. A run with no bath yet has no sheet to weigh against. */
interface ChemRow {
    item_id: string;
    item_name: string;
    planned_qty: string;
    actual_qty: string;
    dose_unit: string | null;
}

const emptyCompleteForm: CompleteForm = { shade_result: '', shade_notes: '' };

/** One WO's baths, rolled up for its list row. */
interface DyeSummary extends RunSummary {
    /** The bath QC is on: the first with no shade yet. */
    toShade: any | null;
    shade: string | null;
}

const EMPTY_SUMMARY: DyeSummary = { runs: [], current: null, open: null, toShade: null, closed: 0, shade: null };

function summarize(runs: any[]): DyeSummary {
    if (!runs.length) return EMPTY_SUMMARY;
    const open = runs.find(r => !r.completed_at) ?? null;
    const shade = SHADE_RANK.find(s => runs.some(r => r.shade_result === s)) ?? null;
    return {
        runs,
        current: open ?? runs[runs.length - 1],
        open,
        toShade: runs.find(r => !r.shade_result) ?? null,
        closed: runs.filter(r => r.completed_at).length,
        shade,
    };
}

function ShadeChip({ shade }: { shade: string }) {
    const c = SHADE_COLORS[shade] ?? { bg: '#eee', color: '#333' };
    return (
        <span style={{
            padding: '0 5px',
            borderRadius: CHIP_RADIUS,
            fontSize: 9,
            fontWeight: 700,
            background: c.bg,
            color: c.color,
            border: '1px solid #ccc',
            whiteSpace: 'nowrap',
        }}>{shade}</span>
    );
}

export default function DyeingOrdersTab({ items, authFetch }: DyeingOrdersTabProps) {
    const { attributes } = useData();
    const { hasPermission } = useUser();
    // Setup (bath, ropes, chemicals) and the shade are separate jobs, and neither
    // closes the bath: that is the Dyeing Monitor's Stop.
    const canManage = hasPermission('dye_order.edit');
    const canShade = hasPermission('dye_order.record_shade');

    const xpInput = makeInput();
    const xpBtn = makeBtn();
    const xpPrimaryBtn = makePrimaryBtn();

    const [createWo, setCreateWo] = useState<any | null>(null);
    // The run the modal is configuring, or null when it is cutting a new one. Held
    // as the row object rather than an id: paging away from it must not strip the
    // form (the retained-selection trap in CLAUDE.md).
    const [editRun, setEditRun] = useState<any | null>(null);
    // The work orders going into ONE bath. Non-null puts the run panel in bulk mode:
    // the fields that describe the vessel are typed once and every selected order's
    // run takes them (POST /dyeing-runs/bulk).
    const [bulkWos, setBulkWos] = useState<any[] | null>(null);
    // Recipe picker: server-side search over summary rows (recipes number in the
    // thousands — one per lab dip), primed only while the run modal is open.
    const { results: recipeResults, onSearch: onSearchRecipes, resolve: resolveRecipe, ensure: ensureRecipes } =
        useDyeRecipeSearch({ enabled: !!createWo });
    const [chemRows, setChemRows] = useState<ChemRow[]>([]);
    const [showCompleteModal, setShowCompleteModal] = useState<any | null>(null);
    const [createForm, setCreateForm] = useState<CreateForm>(emptyCreateForm);
    // The picked recipe may never have been on a search page (an edited run, a
    // server-side shade match), so fetch its label by id and keep it in the options.
    useEffect(() => { if (createForm.recipe_id) ensureRecipes([createForm.recipe_id]); },
        [createForm.recipe_id, ensureRecipes]);
    const recipeOptions = useMemo(() => {
        const opts = recipeResults.map(recipeToOption);
        const picked = createForm.recipe_id && resolveRecipe(createForm.recipe_id);
        return picked && !opts.some(o => o.value === String(picked.id)) ? [recipeToOption(picked), ...opts] : opts;
    }, [recipeResults, resolveRecipe, createForm.recipe_id]);
    const [completeForm, setCompleteForm] = useState<CompleteForm>(emptyCompleteForm);
    const [saving, setSaving] = useState(false);
    const [errorMsg, setErrorMsg] = useState<string | null>(null);
    // The Kartu Celup being previewed for one bath (a group header's orders).
    const [kartuCelup, setKartuCelup] = useState<{ recipe: any; bath: KartuCelupBath; doses: any } | null>(null);

    // Live dose preview under the create form, and the read-only sheet the shade
    // screen shows so QC can see what the bath was dosed at.
    const [dosePreview, setDosePreview] = useState<DosePreview | null>(null);
    const [completeDoses, setCompleteDoses] = useState<DosePreview | null>(null);
    // Generation counter: the preview refires on every keystroke of substrate/volume,
    // so without it a slow earlier response lands after a newer one and shows doses
    // for a bath the operator has already changed.
    const doseGen = useRef(0);

    const list = useRunOrders<DyeSummary>({
        centerTypes: ['DYEING', 'CELUP'],
        runsPath: 'dyeing-runs',
        summarize,
        sortBy: { recipe: sum => sum.current?.recipe_name, shade: sum => sum.shade },
        authFetch,
    });
    const { runsByWo, reloadRuns } = list;
    const { fmtDateTime } = useShortDates();

    // How many runs share each bath, across every WO on this page. A shared bath is
    // one vessel of water recorded once per order, so a dose sheet read on its own
    // is one Nth of a story — the chip is what says so.
    const bathSizes = useMemo(() => {
        const counts: Record<string, number> = {};
        Object.values(runsByWo).flat().forEach((r: any) => {
            if (r?.bath_group_id) counts[String(r.bath_group_id)] = (counts[String(r.bath_group_id)] || 0) + 1;
        });
        return counts;
    }, [runsByWo]);

    // ── Rope speed presets ────────────────────────────────────────────────────
    // The same `Dyeing Speed` system attribute the monitor's rate modal picks off, so
    // a bath set up here and a rate set at the vessel come from one list. A value
    // names the shade depth and carries its yd/min ("Tua (3)"); the number is parsed
    // out in shared/dyeingSpeed, which is also why a pre-label bare "60" still works.
    const speedOptions = useMemo(() => speedPresets(attributes), [attributes]);
    // The preset the typed value corresponds to, matched numerically — the stored
    // column is Numeric(10,3), so "3" and "3.000" are the same speed and must not
    // fall out of the picker as a custom one.
    const speedPreset = useMemo(
        () => presetFor(speedOptions, createForm.yards_per_min),
        [speedOptions, createForm.yards_per_min],
    );

    /** Weigh a recipe against a bath, server-side. Volume wins over ratio; the
     *  backend derives whichever is missing (dyeing_dose_service.solve_bath). */
    const fetchDoses = useCallback(async (
        recipeId: string,
        substrateQty: string | number | null | undefined,
        volumeLiters: string | number | null | undefined,
        liquorRatio?: string | number | null,
    ): Promise<DosePreview | null> => {
        if (!recipeId) return null;
        const qs = new URLSearchParams();
        if (substrateQty) qs.set('substrate_qty', String(substrateQty));
        if (volumeLiters) qs.set('bath_volume_liters', String(volumeLiters));
        else if (liquorRatio) qs.set('liquor_ratio', String(liquorRatio));
        try {
            const res = await authFetch(`${API_BASE}/dye-recipes/${recipeId}/doses?${qs.toString()}`);
            if (!res.ok) return null;
            return await res.json();
        } catch {
            return null;
        }
    }, [authFetch]);

    // Debounced so typing a substrate weight doesn't fire a request per keystroke —
    // same 350ms the item search uses.
    useEffect(() => {
        if (!createWo || !createForm.recipe_id) { setDosePreview(null); return; }
        const gen = ++doseGen.current;
        const timer = setTimeout(async () => {
            const data = await fetchDoses(
                createForm.recipe_id, createForm.substrate_qty,
                createForm.volume_air_liters, createForm.liquor_ratio,
            );
            if (gen === doseGen.current) setDosePreview(data);
        }, 350);
        return () => clearTimeout(timer);
    }, [
        createWo, createForm.recipe_id, createForm.substrate_qty,
        createForm.volume_air_liters, createForm.liquor_ratio, fetchDoses,
    ]);

    /** Open the run panel: configuring `run` when one is passed, cutting a new bath
     *  otherwise. WO creation cuts run #1 empty, so configuring is the normal case
     *  and creating is the multi-bath exception. */
    const handleOpenCreateRun = async (wo: any, run?: any) => {
        setCreateWo(wo);
        setEditRun(run ?? null);
        setDosePreview(null);
        setErrorMsg(null);
        if (run) {
            setCreateForm({
                recipe_id: run.recipe_id ? String(run.recipe_id) : '',
                substrate_qty: run.substrate_qty != null ? String(run.substrate_qty) : '',
                input_batch_id: run.input_batch_id ? String(run.input_batch_id) : '',
                liquor_ratio: run.liquor_ratio != null ? String(run.liquor_ratio) : '',
                volume_air_liters: run.volume_air_liters != null ? String(run.volume_air_liters) : '',
                lines: run.lines != null ? String(run.lines) : '',
                yards_per_min: run.yards_per_min != null ? String(run.yards_per_min) : '',
                machine_speed: run.machine_speed != null ? String(run.machine_speed) : '',
                machine_pressure: run.machine_pressure ?? '',
                temperature_c: run.temperature_c != null ? String(run.temperature_c) : '',
                duration_min: run.duration_min != null ? String(run.duration_min) : '',
                operator_name: run.operator_name ?? '',
                notes: run.notes ?? '',
            });
            setChemRows((run.chemicals ?? []).map((c: any) => ({
                item_id: String(c.item_id ?? ''),
                item_name: c.item_name ?? String(c.item_id ?? ''),
                planned_qty: c.planned_qty != null ? String(c.planned_qty) : '',
                actual_qty: c.actual_qty ? String(c.actual_qty) : '',
                dose_unit: c.dose_unit ?? null,
            })));
            return;
        }
        setCreateForm(emptyCreateForm);
        setChemRows([]);
        try {
            const res = await authFetch(`${API_BASE}/dye-recipes/match?work_order_id=${wo.id}`);
            if (res.ok) {
                const data = await res.json();
                if (data.match?.id) setCreateForm(f => ({ ...f, recipe_id: String(data.match.id) }));
            }
        } catch {
            // silently fail — user can still select manually
        }
    };

    /** Set one bath up across several orders. The recipe is matched off the first —
     *  they are one shade by construction, so any of them answers the same. */
    /** The recipe a bath's card prints: the first of its orders' current runs that
     *  carries one. Null means nothing in the vessel has a recipe to print. */
    const bathRecipeIdOf = (wos: any[]) =>
        wos.map(w => list.summaryOf(w).current?.recipe_id).find(Boolean) ?? null;

    /** Print one Kartu Celup for the whole vessel. The load is every order's cloth
     *  summed; the water is the vessel's, counted once (a shared bath carries the
     *  same volume on every run). Doses are weighed server-side against that pair —
     *  dyeing_dose_service stays the only formula. No volume recorded yet means no
     *  g/L grams: the card prints the rates for the floor to weigh, same rule as the
     *  Kartu Kerja. */
    const handlePrintBath = async (wos: any[]) => {
        const recipeId = bathRecipeIdOf(wos);
        if (!recipeId) return;
        // The card prints the recipe whole (lines, wash baths, finishing) — fetched here
        // rather than held for every recipe in the plant.
        const rres = await authFetch(`${API_BASE}/dye-recipes/${recipeId}`);
        if (!rres.ok) return;
        const recipe = await rres.json();
        const runs = wos.map(w => list.summaryOf(w).current).filter(Boolean);
        const load = wos.reduce((t, w) => {
            const run = list.summaryOf(w).current;
            return t + (Number(run?.substrate_qty ?? w.qty) || 0);
        }, 0);
        const withBath = runs.find((r: any) => r.volume_air_liters != null);
        const volume = withBath?.effective_bath_liters ?? withBath?.volume_air_liters ?? null;
        // What the stager actually put on each WO's line — a bath often runs several
        // greige lots per order, where the run names only one input lot.
        const [doses, lotsByWo] = await Promise.all([
            fetchDoses(String(recipe.id), load || null, volume),
            Promise.all(wos.map(async w => {
                const res = await authFetch(`${API_BASE}/work-orders/${w.id}/required-materials`).catch(() => null);
                const rows = res?.ok ? await res.json() : [];
                const lots = (rows || []).flatMap((r: any) => (r.staged_lots || []).map((l: any) =>
                    `${l.batch_number}${l.qty ? ` (${Number(l.qty).toLocaleString()}${r.uom ? ` ${r.uom}` : ''})` : ''}`));
                const run = list.summaryOf(w).current;
                return { wo: w.code || w.name, lots: lots.length ? lots : [run?.input_batch_number].filter(Boolean) };
            })),
        ]);
        const first: any = withBath ?? runs[0] ?? {};
        setKartuCelup({
            recipe,
            doses,
            bath: {
                wo_codes: wos.map(w => w.code || w.name),
                item_names: wos.map(w => w.item_name),
                mo_codes: wos.map(w => w.root_mo_code || w.mo_code),
                color_codes: wos.map(w => w.color_code
                    || (w.labdip_variant_code ? `${w.labdip_variant_code} (lab dip pending)` : '')),
                color_labs: wos.map(w => w.color_lab),
                sizes: wos.map(w => w.size_label),
                color_variants: wos.map(w => w.color_label),
                combos: wos.map(w => w.combo_label),
                substrate_qty: load || null,
                volume_liters: volume,
                liquor_ratio: volume && load ? volume / load : null,
                machine: wos[0]?.work_center_name ?? null,
                speed: first.yards_per_min ?? null,
                pressure: first.machine_pressure ?? null,
                ropes: first.lines ?? null,
                lots: runs.map((r: any) => r.input_batch_number),
                lots_by_wo: lotsByWo,
                po_refs: wos.flatMap(w => w.customer_po_refs || []),
                customers: wos.flatMap(w => w.customer_names || []),
            },
        });
    };

    const handleOpenBulk = async (wos: any[]) => {
        setCreateWo(wos[0]);
        setBulkWos(wos);
        setEditRun(null);
        setChemRows([]);
        setDosePreview(null);
        setErrorMsg(null);
        setCreateForm(emptyCreateForm);
        try {
            const res = await authFetch(`${API_BASE}/dye-recipes/match?work_order_id=${wos[0].id}`);
            if (res.ok) {
                const data = await res.json();
                if (data.match?.id) setCreateForm(f => ({ ...f, recipe_id: String(data.match.id) }));
            }
        } catch {
            // silently fail — user can still select manually
        }
    };

    const setChemActual = (itemId: string, value: string) =>
        setChemRows(prev => prev.map(r => r.item_id === itemId ? { ...r, actual_qty: value } : r));

    const handleCreateFormChange = (field: keyof CreateForm, value: string) =>
        setCreateForm(prev => ({ ...prev, [field]: value }));

    /** Write the run's setup, and the chemical actuals if any were typed.
     *
     *  Configuring an existing run PATCHes it; the volume is what fills the bath, so
     *  that call is also what moves the run to IN_PROGRESS and freezes its dose
     *  sheet (backend update_dyeing_run). Actuals go in a second call because they
     *  are a different act on a different route — the bath must land even if nobody
     *  has weighed anything yet. */
    const handleSaveRun = async () => {
        if (!createWo) return;
        setSaving(true);
        setErrorMsg(null);
        try {
            const fields: any = {
                recipe_id: createForm.recipe_id || null,
                // Null = take the WO's own qty (backend create_dyeing_run).
                substrate_qty: createForm.substrate_qty ? parseFloat(createForm.substrate_qty) : null,
                liquor_ratio: createForm.liquor_ratio ? parseFloat(createForm.liquor_ratio) : null,
                volume_air_liters: createForm.volume_air_liters ? parseFloat(createForm.volume_air_liters) : null,
                lines: createForm.lines ? parseInt(createForm.lines, 10) : null,
                yards_per_min: createForm.yards_per_min ? parseFloat(createForm.yards_per_min) : null,
                machine_speed: createForm.machine_speed ? parseFloat(createForm.machine_speed) : null,
                machine_pressure: createForm.machine_pressure || null,
                temperature_c: createForm.temperature_c ? parseFloat(createForm.temperature_c) : null,
                duration_min: createForm.duration_min ? parseInt(createForm.duration_min, 10) : null,
                operator_name: createForm.operator_name || null,
                notes: createForm.notes || null,
                input_batch_id: createForm.input_batch_id || null,
            };
            if (bulkWos) {
                const res = await authFetch(`${API_BASE}/dyeing-runs/bulk`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    // No substrate and no input lot: those are per-order, and the
                    // backend defaults each run's load to its own work order's qty.
                    body: JSON.stringify({
                        work_order_ids: bulkWos.map(w => String(w.id)),
                        recipe_id: fields.recipe_id,
                        liquor_ratio: fields.liquor_ratio,
                        volume_air_liters: fields.volume_air_liters,
                        lines: fields.lines,
                        yards_per_min: fields.yards_per_min,
                        machine_speed: fields.machine_speed,
                        machine_pressure: fields.machine_pressure,
                        temperature_c: fields.temperature_c,
                        duration_min: fields.duration_min,
                        operator_name: fields.operator_name,
                        notes: fields.notes,
                    }),
                });
                if (!res.ok) {
                    const err = await res.json().catch(() => ({}));
                    setErrorMsg(err.detail || 'Failed to set the bath up.');
                    return;
                }
                setCreateWo(null);
                setBulkWos(null);
                setCreateForm(emptyCreateForm);
                list.clearSelection();
                reloadRuns();
                return;
            }
            const res = editRun
                ? await authFetch(`${API_BASE}/dyeing-runs/${editRun.id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(fields),
                })
                : await authFetch(`${API_BASE}/dyeing-runs`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...fields, work_order_id: String(createWo.id) }),
                });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setErrorMsg(err.detail || (editRun ? 'Failed to save the run.' : 'Failed to create run.'));
                return;
            }
            const entered = chemRows.filter(r => r.item_id && r.actual_qty !== '' && !isNaN(parseFloat(r.actual_qty)));
            if (editRun && entered.length) {
                const chemRes = await authFetch(`${API_BASE}/dyeing-runs/${editRun.id}/chemicals`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        // planned_qty is never sent: the snapshot is what the operator
                        // was told to weigh, and recording what they weighed must not
                        // rewrite it — that difference is the only variance signal.
                        chemicals: entered.map(r => ({ item_id: r.item_id, actual_qty: parseFloat(r.actual_qty) })),
                    }),
                });
                if (!chemRes.ok) {
                    const err = await chemRes.json().catch(() => ({}));
                    setErrorMsg(err.detail || 'Bath saved, but the chemicals used were not recorded.');
                    reloadRuns();
                    return;
                }
            }
            setCreateWo(null);
            setEditRun(null);
            setCreateForm(emptyCreateForm);
            setChemRows([]);
            reloadRuns();
        } catch {
            setErrorMsg(editRun ? 'Network error saving the run.' : 'Network error creating run.');
        } finally {
            setSaving(false);
        }
    };

    const handleOpenShade = async (run: any) => {
        setCompleteForm({
            shade_result: run.shade_result ?? '',
            shade_notes: run.shade_notes ?? '',
        });
        setCompleteDoses(null);
        setShowCompleteModal(run);
        setErrorMsg(null);

        if (!run.recipe_id) return;
        // Reference only, and read-only: it labels each row's basis and unit so the
        // recorded quantities below are legible. The numbers QC is looking at were
        // snapshotted when the bath was filled — recomputing them here would show
        // what the recipe says today instead of what the operator weighed.
        setCompleteDoses(await fetchDoses(run.recipe_id, run.substrate_qty, run.volume_air_liters));
    };

    const handleCompleteFormChange = (field: keyof CompleteForm, value: string) =>
        setCompleteForm(prev => ({ ...prev, [field]: value }));

    /** Record the shade, and only that: closing the bath is the monitor's Stop. */
    const handleSaveShade = async () => {
        if (!showCompleteModal) return;
        setSaving(true);
        setErrorMsg(null);
        try {
            const res = await authFetch(`${API_BASE}/dyeing-runs/${showCompleteModal.id}/shade`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    shade_result: completeForm.shade_result,
                    shade_notes: completeForm.shade_notes || null,
                }),
            });
            if (!res.ok) {
                const err = await res.json().catch(() => ({}));
                setErrorMsg(err.detail || 'Failed to record the shade result.');
            } else {
                setShowCompleteModal(null);
                setCompleteForm(emptyCompleteForm);
                setCompleteDoses(null);
                reloadRuns();
            }
        } catch {
            setErrorMsg('Network error recording the shade result.');
        } finally {
            setSaving(false);
        }
    };

    const subTh = lvSubTh();
    const subTd = lvSubTd();

    // One row per DyeingRun. Everything here is read-only except the shade: the bath
    // itself is filled from the WO log, where the operator is standing.
    const renderRuns = (wo: any, sum: DyeSummary) => (
        <div style={{ maxHeight: 240, overflowY: 'auto' }}>
            <table style={{ ...lvSubTable(), border: 'none' }}>
                <thead>
                    <tr>
                        <th style={{ ...subTh, width: 34 }}>Run</th>
                        <th style={subTh}>Recipe</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }}>Substrate</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }} title="Bath planned at WO creation. Only on runs cut before the bath moved onto the run itself.">Plan L</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 62 }} title="Water the floor actually filled">Actual L</th>
                        <th style={{ ...subTh, textAlign: 'right', width: 52 }}>L:R</th>
                        <th style={{ ...subTh, width: 78 }}>Status</th>
                        <th style={{ ...subTh, width: 62 }}>Shade</th>
                        <th style={{ ...subTh, width: 96 }} title="When the shade started being matched at the vessel">Matching</th>
                        <th style={{ ...subTh, width: 96 }}>Started</th>
                        <th style={{ ...subTh, width: 96 }}>Completed</th>
                        <th style={{ ...subTh, width: 30 }} />
                    </tr>
                </thead>
                <tbody>
                    {sum.runs.map((run: any, ri: number) => {
                        const recipeName = run.recipe_name ?? null;
                        // Gate the action on the SHADE, not on `status` and not on
                        // the close: status is derived from the WO too (backend
                        // services/dyeing_run_service), and closing the bath is now
                        // its own floor act on the vessel card. The shade is QC at a
                        // later moment and must stay recordable after both.
                        const bathClosed = !!run.shade_result;
                        const bathFilled = !!run.started_at || run.volume_air_liters != null;
                        // Setting a bath up is not running it: the shade button lights up after the start.
                        const bathRan = !!run.started_at || !!run.completed_at;
                        return (
                            <tr key={run.id} style={lvSubRow(ri)}>
                                <td style={{ ...subTd, fontWeight: 'bold' }}>
                                    #{run.run_number}
                                    {run.bath_group_id && (bathSizes[String(run.bath_group_id)] || 0) > 1 && (
                                        <span
                                            title={`One bath shared with ${(bathSizes[String(run.bath_group_id)] || 1) - 1} other work order(s) — the volume and every dose below are the whole vessel's, counted once per order`}
                                            style={{ marginLeft: 3, borderRadius: CHIP_RADIUS, fontSize: 8, fontWeight: 'bold', color: '#1d4f7c', background: '#dbeafe', border: '1px solid #8fb6d9', padding: '0 3px', whiteSpace: 'nowrap' }}
                                        >x{bathSizes[String(run.bath_group_id)]}</span>
                                    )}
                                </td>
                                <td style={{ ...subTd, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={recipeName || undefined}>
                                    {recipeName ?? <Dash />}
                                </td>
                                <td style={{ ...subTd, textAlign: 'right' }}>{fmtDose(run.substrate_qty, 2)}</td>
                                <td style={{ ...subTd, textAlign: 'right', color: '#666' }}>{fmtDose(run.planned_volume_air_liters, 1)}</td>
                                <td style={{ ...subTd, textAlign: 'right', fontWeight: 'bold' }}>{fmtDose(run.volume_air_liters, 1)}</td>
                                <td style={{ ...subTd, textAlign: 'right', color: '#666' }}>
                                    {run.liquor_ratio != null ? `1:${fmtDose(run.liquor_ratio, 2)}` : '—'}
                                </td>
                                <td style={subTd}><StatusChip status={run.status || 'PENDING'} tint /></td>
                                <td style={subTd}>
                                    {run.shade_result
                                        ? <ShadeChip shade={run.shade_result} />
                                        : <Dash />}
                                </td>
                                <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.color_matching_at)}</td>
                                <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.started_at)}</td>
                                <td style={{ ...subTd, color: '#666', whiteSpace: 'nowrap' }}>{fmtDateTime(run.completed_at)}</td>
                                <td style={{ ...subTd, textAlign: 'right' }}>
                                    {/* Two actions. Setup: the bath, the ropes, the speed and the
                                        chemicals actually weighed — this is where a run is
                                        configured, since the WO form carries no dyeing fields and
                                        the WO log records only kg out. Shade: QC, a different
                                        person at a later moment, which is why it stays its own
                                        panel. */}
                                    {canManage && !run.completed_at && (
                                        <XPActionButton
                                            tone={bathFilled ? 'neutral' : 'primary'}
                                            icon="bi-sliders"
                                            title={bathFilled
                                                ? 'Correct the bath, or record the chemicals actually used'
                                                : 'Configure this bath — volume, ropes, speed and load'}
                                            onClick={() => handleOpenCreateRun(wo, run)}
                                        />
                                    )}
                                    <XPActionButton
                                        tone={!bathClosed && bathRan && canShade ? 'primary' : 'neutral'}
                                        icon={bathClosed || !canShade ? 'bi-eye' : 'bi-eyedropper'}
                                        title={bathClosed || !canShade
                                            ? 'View the bath, its dose sheet and the chemicals used'
                                            : 'Record the shade result'}
                                        onClick={() => handleOpenShade(run)}
                                    />
                                </td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );

    // Read-only once the SHADE is recorded, not once the bath is closed: a batch
    // completed at the vessel is still waiting for QC to look at it.
    const shadeModalClosed = !!showCompleteModal?.shade_result;
    const shadeOpenBath = !!showCompleteModal && !showCompleteModal.completed_at
        && !['COMPLETED', 'CANCELLED'].includes(showCompleteModal.status);
    const shadeModalNote = shadeModalClosed ? null
        : !canShade ? 'View only. Recording a shade needs the Record Shade permission.'
        : !shadeOpenBath ? null
        : `This bath ${showCompleteModal.started_at ? 'is still running' : 'was never started'} on the Dyeing Monitor. You can record the shade, but the bath stays open until it is stopped there or its work order is finished.`;

    return (
        <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, fontFamily: xpFont}}>
            <RunOrdersList
                list={list}
                tableId="dyeing-orders"
                noun="dyeing"
                icon="bi-droplet-half"
                minWidth={1596}
                machineLabel="Vessel"
                detailMachineLabel="Vessel"
                allMachines="All Vessels"
                sharedAs="bath"
                productWidth="14%"
                machineWidth="10%"
                columns={[
                    { label: 'Recipe', sort: 'recipe', width: '12%' },
                    { label: 'Substrate', width: 74, align: 'right' },
                    { label: 'Bath (L)', width: 74, align: 'right' },
                ]}
                cells={({ current: cur }) => (
                    <>
                        {/* Recipe / substrate / bath come from the WO's current bath — the
                            first one nobody closed, else the last one cut. */}
                        <td style={{ ...runTd, fontSize: 10, overflow: 'hidden' }}
                            title={cur?.recipe_name || undefined}>
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}>
                                {cur?.recipe_name
                                    ?? <span style={{ color: '#bbb' }}>—</span>}
                            </span>
                        </td>
                        <td style={{ ...runTd, fontSize: 10, textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {cur ? fmtDose(cur.substrate_qty, 2) : <span style={{ color: '#bbb' }}>—</span>}
                        </td>
                        {/* The bath every dose is weighed from: the actual once the floor
                            filled it, the plan until then (backend effective_bath_liters).
                            A plan is greyed so a supervisor can tell a proposal from a fact. */}
                        <td style={{ ...runTd, fontSize: 10, textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {cur ? (
                                <span
                                    style={{ color: cur.volume_air_liters != null ? undefined : '#888', fontStyle: cur.volume_air_liters != null ? undefined : 'italic' }}
                                    title={cur.volume_air_liters != null ? 'Bath the floor filled' : 'Planned bath — the floor has not recorded one yet'}
                                >
                                    {fmtDose(cur.effective_bath_liters ?? cur.volume_air_liters ?? cur.planned_volume_air_liters, 1)}
                                </span>
                            ) : <span style={{ color: '#bbb' }}>—</span>}
                        </td>
                    </>
                )}
                runsLabel="Baths"
                runNoun={['bath', 'baths']}
                closedWord="closed"
                lastColumn={{ label: 'Shade', sort: 'shade', width: 74 }}
                lastCell={sum => (
                    <td style={{ ...runTd, whiteSpace: 'nowrap' }}>
                        {sum.shade
                            ? <ShadeChip shade={sum.shade} />
                            : <span style={{ color: '#bbb' }}>—</span>}
                    </td>
                )}
                groupNote={rows => ` · ${fmtDose(rows.reduce((t: number, w: any) => t + (Number(w.qty) || 0), 0), 2)} total`}
                groupActions={(wos, ticked) => (
                    <>
                        {(() => {
                            const printable = !!bathRecipeIdOf(wos);
                            return (
                                <XPActionButton
                                    icon="bi-printer"
                                    label={`Print Kartu Celup (${wos.length})`}
                                    disabled={!printable}
                                    title={!printable
                                        ? 'No recipe on these orders yet — set up the bath first'
                                        : ticked
                                            ? 'One card for the ticked orders in this bath'
                                            : 'One card for every order in this bath. Tick rows to leave some out.'}
                                    onClick={() => handlePrintBath(wos)}
                                />
                            );
                        })()}
                        {canManage && (
                            <XPActionButton
                                tone="primary"
                                icon="bi-droplet-half"
                                label={`Set Up Bath (${wos.length})`}
                                title={ticked
                                    ? 'One vessel, one setup — every ticked order takes this bath'
                                    : 'One vessel, one setup — every order in this group takes this bath. Tick rows to leave some out.'}
                                onClick={() => {
                                    // A group of one has no bath to share: hand it to the
                                    // single-run panel rather than refusing (the bulk route
                                    // wants two, and one order in a vessel is just a run).
                                    if (wos.length < 2) {
                                        const only = wos[0];
                                        handleOpenCreateRun(only, list.summaryOf(only).open ?? undefined);
                                        return;
                                    }
                                    handleOpenBulk(wos);
                                }}
                            />
                        )}
                    </>
                )}
                rowActions={sum => (
                    // The shade is the only thing this tab writes. It acts on the WO's first
                    // bath with no shade; every bath is reachable in the expanded row.
                    sum.toShade ? (
                        <XPActionButton
                            tone={canShade && (sum.toShade.started_at || sum.toShade.completed_at) ? 'primary' : 'neutral'}
                            icon={canShade ? 'bi-eyedropper' : 'bi-eye'}
                            title={canShade
                                ? `Record the shade result for bath #${sum.toShade.run_number}`
                                : 'View the bath and the chemicals used'}
                            onClick={() => handleOpenShade(sum.toShade)}
                        />
                    ) : sum.current ? (
                        <XPActionButton
                            icon="bi-eye"
                            title={`View bath #${sum.current.run_number}`}
                            onClick={() => handleOpenShade(sum.current)}
                        />
                    ) : null
                )}
                onCreateRun={canManage ? wo => handleOpenCreateRun(wo) : undefined}
                createTitle="Cut an extra bath. Run #1 is created with the work order — configure it from its own row instead"
                runsTable={renderRuns}
            />

            {/* The run panel — where a bath is configured, and the only place it is.
                WO creation cuts run #1 carrying just the recipe its gate matched; the
                volume, the ropes, the speed and the load are typed here, by the
                operator at the vessel. The work order log records kg of output and
                nothing else. Cutting a second bath by hand uses the same form. */}
            {createWo && (
                <ModalWrapper
                    isOpen={!!createWo}
                    onClose={() => { setCreateWo(null); setEditRun(null); setBulkWos(null); setCreateForm(emptyCreateForm); setChemRows([]); setErrorMsg(null); }}
                    title={bulkWos
                        ? `Set Up Bath — ${bulkWos.length} work orders on ${createWo.work_center_name || 'one vessel'}`
                        : editRun
                            ? `Dyeing Run #${editRun.run_number} — ${createWo.code || createWo.name}`
                            : `New Dyeing Run — ${createWo.code || createWo.name}`}
                    size="lg"
                    modeless
                    footer={<>
                        <button className={XP_BTN} style={{ ...xpPrimaryBtn, padding: '3px 16px' }} onClick={handleSaveRun} disabled={saving}>
                            {saving ? 'Saving...' : bulkWos ? `Set Up ${bulkWos.length} Runs` : editRun ? 'Save Bath' : 'Save Run'}
                        </button>
                        <button className={XP_BTN} style={{ ...xpBtn, padding: '3px 16px' }} onClick={() => { setCreateWo(null); setEditRun(null); setBulkWos(null); setCreateForm(emptyCreateForm); setChemRows([]); setErrorMsg(null); }} disabled={saving}>
                            Cancel
                        </button>
                    </>}
                >
                    <div>
                        {errorMsg && (
                            <div style={{ background: 'var(--terras-chip-amber-bg, #fff3cd)', border: '1px solid var(--terras-chip-amber-border, #ffc107)', borderRadius: CHIP_RADIUS, padding: '3px 8px', fontSize: 11, color: 'var(--terras-chip-amber-text, #664d03)', marginBottom: 6 }}>
                                {errorMsg}
                            </div>
                        )}
                        {/* What is going in the vessel. Named rather than counted: a
                            planner about to commit 900 L to four orders should see
                            which four, and how much cloth that is in total. */}
                        {bulkWos && (
                            <TintCard
                                title={<>In this bath — {bulkWos.length} orders,{' '}
                                    {fmtDose(bulkWos.reduce((t, w) => t + (Number(w.qty) || 0), 0), 2)} total</>}
                                style={{ marginBottom: 6, fontSize: 10 }}
                                bodyStyle={{ padding: '6px 8px' }}
                            >
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                                    {bulkWos.map(w => (
                                        <CodeChip key={String(w.id)} code={`${w.code || w.name} · ${fmtDose(w.qty, 2)}`} tone="accent" />
                                    ))}
                                </div>
                                <div style={{ color: 'var(--terras-win-text-3, #888)', marginTop: 4 }}>
                                    The bath below is the vessel's, and is recorded whole on every run —
                                    not split between them. Each run keeps its own load, kg and clock.
                                </div>
                            </TintCard>
                        )}
                        <div className="phone-stack" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '4px 12px' }}>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Recipe</span>
                                <SearchableSelect
                                    size="sm"
                                    options={recipeOptions}
                                    value={createForm.recipe_id}
                                    onChange={v => handleCreateFormChange('recipe_id', v)}
                                    onSearch={onSearchRecipes}
                                    placeholder="-- select recipe --"
                                />
                            </label>
                            {/* Both are per-ORDER, so a shared bath has no single answer
                                for either: each run takes its own work order's qty. */}
                            {!bulkWos && (
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                    <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Substrate Qty</span>
                                    <input type="number" style={xpInput} value={createForm.substrate_qty}
                                        onChange={e => handleCreateFormChange('substrate_qty', e.target.value)}
                                        placeholder={createWo.qty != null ? `WO qty ${createWo.qty}` : 'e.g. 100'} />
                                </label>
                            )}
                            {!bulkWos && (
                                <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                    <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Input Lot</span>
                                    <input type="text" style={xpInput} value={createForm.input_batch_id}
                                        onChange={e => handleCreateFormChange('input_batch_id', e.target.value)} placeholder="lot number" />
                                </label>
                            )}
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span
                                    style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}
                                    title="Litres of water per kg of substrate. Used to derive the bath volume when Volume Air is left blank; an entered Volume Air always wins."
                                >Liquor Ratio (1:x)</span>
                                <input type="number" style={xpInput} value={createForm.liquor_ratio}
                                    onChange={e => handleCreateFormChange('liquor_ratio', e.target.value)} placeholder="e.g. 10" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span
                                    style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}
                                    title="Water volume of the bath, in litres. Every g/L chemical is weighed out against this. Leave blank to have it derived from the liquor ratio."
                                >Volume Air (L)</span>
                                <input type="number" step="0.1" style={xpInput} value={createForm.volume_air_liters}
                                    onChange={e => handleCreateFormChange('volume_air_liters', e.target.value)} placeholder="e.g. 190" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span
                                    style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}
                                    title="How many ropes the vessel runs this load on. The dyeing monitor's rate is yd/min per rope x this."
                                >Line (ropes)</span>
                                <input type="number" min="1" step="1" style={xpInput} value={createForm.lines}
                                    onChange={e => handleCreateFormChange('lines', e.target.value)} placeholder="1" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span
                                    style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}
                                    title="Rope speed for this bath, picked by shade depth off the Dyeing Speed attribute. Times the rope count, this is the vessel's rate on the dyeing monitor."
                                >Speed (yd/min per rope)</span>
                                <select
                                    style={{ ...xpInput, height: 22 }}
                                    value={createForm.yards_per_min === '' ? '' : (speedPreset ? String(speedPreset.n) : '__custom')}
                                    onChange={e => { if (e.target.value !== '__custom') handleCreateFormChange('yards_per_min', e.target.value); }}
                                >
                                    <option value="">-- select --</option>
                                    {speedOptions.map(p => (
                                        <option key={p.id} value={String(p.n)}>{p.label}</option>
                                    ))}
                                    {/* A speed the floor typed, or one curated away since, still has to
                                        read as the current value instead of snapping to a preset. */}
                                    {createForm.yards_per_min !== '' && !speedPreset && (
                                        <option value="__custom">{createForm.yards_per_min} (custom)</option>
                                    )}
                                </select>
                                {/* The escape hatch, under the picker and narrower than it: a vessel run
                                    at a speed nobody has added to the list must still be recordable, but
                                    the list is the path. Same shape as the monitor's rate modal. */}
                                <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 9, color: 'var(--terras-win-text-3, #777)' }}>
                                    or type
                                    <input type="number" min="0" step="any"
                                        style={{ ...xpInput, width: 58 }}
                                        value={createForm.yards_per_min}
                                        onChange={e => handleCreateFormChange('yards_per_min', e.target.value)} />
                                    {speedOptions.length === 0 && (
                                        <span style={{ color: 'var(--terras-status-amber, #a06000)' }}>none curated yet</span>
                                    )}
                                </span>
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Speed</span>
                                <input type="number" step="0.1" style={xpInput} value={createForm.machine_speed}
                                    onChange={e => handleCreateFormChange('machine_speed', e.target.value)} placeholder="e.g. 7" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Tekanan (Pressure)</span>
                                <input type="text" style={xpInput} value={createForm.machine_pressure}
                                    onChange={e => handleCreateFormChange('machine_pressure', e.target.value)} placeholder="pressure" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Temperature (C)</span>
                                <input type="number" style={xpInput} value={createForm.temperature_c}
                                    onChange={e => handleCreateFormChange('temperature_c', e.target.value)} placeholder="e.g. 60" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Duration (min)</span>
                                <input type="number" style={xpInput} value={createForm.duration_min}
                                    onChange={e => handleCreateFormChange('duration_min', e.target.value)} placeholder="e.g. 45" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Operator Name</span>
                                <input type="text" style={xpInput} value={createForm.operator_name}
                                    onChange={e => handleCreateFormChange('operator_name', e.target.value)} placeholder="operator" />
                            </label>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1, gridColumn: 'span 2' }}>
                                <span style={{ fontSize: 10, color: 'var(--terras-win-text-2, #444)' }}>Notes</span>
                                <input type="text" style={xpInput} value={createForm.notes}
                                    onChange={e => handleCreateFormChange('notes', e.target.value)} placeholder="optional" />
                            </label>
                        </div>
                        {createForm.recipe_id && (
                            <DoseSheet
                                doses={dosePreview}
                                emptyHint="This recipe has no chemical lines to weigh out."
                                style={{ marginTop: 6}}
                            />
                        )}

                        {/* What actually went into the vessel. Only on a run whose sheet
                            has been frozen — before the bath is filled there is nothing
                            to weigh against, and the preview above is still a proposal.
                            Planned is the snapshot the operator was handed; only the
                            actual is typed, and the gap between them is the only dosing
                            variance the system has. */}
                        {editRun && chemRows.length > 0 && (
                            <div style={{ marginTop: 8 }}>
                                <div style={{ fontSize: 10, fontWeight: 'bold', color: 'var(--terras-win-text-2, #444)', marginBottom: 2 }}>
                                    Chemicals Used
                                </div>
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 10 }}>
                                    <thead>
                                        <tr style={{ background: 'var(--terras-toolbar-bg, #f5f4ef)' }}>
                                            <th style={{ padding: '2px 6px', textAlign: 'left', borderBottom: '1px solid var(--terras-table-line, #d6d3ce)' }}>Chemical</th>
                                            <th style={{ padding: '2px 6px', textAlign: 'right', borderBottom: '1px solid var(--terras-table-line, #d6d3ce)', width: 90 }}>Weigh Out</th>
                                            <th style={{ padding: '2px 6px', textAlign: 'right', borderBottom: '1px solid var(--terras-table-line, #d6d3ce)', width: 90 }}>Actual</th>
                                            <th style={{ padding: '2px 6px', textAlign: 'right', borderBottom: '1px solid var(--terras-table-line, #d6d3ce)', width: 70 }}>Variance</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {chemRows.map((row, idx) => {
                                            const planned = parseFloat(row.planned_qty);
                                            const actual = parseFloat(row.actual_qty);
                                            const variance = (isNaN(actual) ? 0 : actual) - (isNaN(planned) ? 0 : planned);
                                            return (
                                                <tr key={row.item_id || idx} style={{ background: idx % 2 === 0 ? 'var(--terras-table-bg, #fff)' : 'var(--terras-row-stripe-sub, #fbfaf7)' }}>
                                                    <td style={{ padding: '2px 6px' }}>{row.item_name}</td>
                                                    <td style={{ padding: '2px 6px', textAlign: 'right', color: 'var(--terras-win-text-3, #555)', whiteSpace: 'nowrap' }}>
                                                        {isNaN(planned) ? '—' : `${fmtDose(planned, 3)}${row.dose_unit ? ` ${row.dose_unit}` : ''}`}
                                                    </td>
                                                    <td style={{ padding: '2px 4px' }}>
                                                        <input
                                                            type="number" min="0" step="any"
                                                            style={{ ...xpInput, textAlign: 'right' }}
                                                            value={row.actual_qty}
                                                            onChange={e => setChemActual(row.item_id, e.target.value)}
                                                            placeholder={row.dose_unit || ''}
                                                            disabled={!canManage}
                                                        />
                                                    </td>
                                                    <td style={{ padding: '2px 6px', textAlign: 'right', whiteSpace: 'nowrap', color: Math.abs(variance) < 1e-9 ? 'var(--terras-win-text-3, #555)' : variance > 0 ? 'var(--terras-status-red, #900)' : 'var(--terras-status-green, #1a5e1a)' }}>
                                                        {isNaN(actual) ? '—' : `${variance > 0 ? '+' : ''}${fmtDose(variance, 3)}`}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                                <div style={{ fontSize: 9, color: 'var(--terras-win-text-3, #888)', marginTop: 2 }}>
                                    Chemicals are still deducted from stock by BOM percentage, not from these
                                    figures — this records what the vessel actually took.
                                </div>
                            </div>
                        )}
                    </div>
                </ModalWrapper>
            )}

            {/* Shade Result Modal — the QC gate, and the one thing this tab writes.
                The bath, the dose sheet and the chemicals actually used are recorded
                in the work order flow (WOCompletionModal / the mobile scan terminal):
                the bath and the output it produced are one act by one operator, and
                recording them on two screens is what let a WO be finished with its
                bath never recorded. What is left here is genuinely a different
                person at a later moment, judging the colour — so everything below
                the shade fields is read-only context for that judgement. A bath whose
                shade is recorded opens the same panel with the fields locked. */}
            {showCompleteModal && (
                <ModalWrapper
                    isOpen={!!showCompleteModal}
                    onClose={() => { setShowCompleteModal(null); setErrorMsg(null); }}
                    title={`${shadeModalClosed ? 'Bath' : 'Shade Result'} — Dyeing Run #${showCompleteModal.run_number ?? showCompleteModal.id}`}
                    size="lg"
                    modeless
                    footer={<>
                        {!shadeModalClosed && canShade && (
                            <button
                                className={XP_BTN}
                                style={{ ...xpBtn, padding: '3px 16px' }}
                                onClick={handleSaveShade}
                                disabled={saving || !completeForm.shade_result}
                            >
                                {saving ? 'Saving...' : 'Save Shade'}
                            </button>
                        )}
                        <button
                            className={XP_BTN}
                            style={{ ...xpBtn, padding: '3px 16px' }}
                            onClick={() => { setShowCompleteModal(null); setErrorMsg(null); }}
                            disabled={saving}
                        >
                            {shadeModalClosed || !canShade ? 'Close' : 'Cancel'}
                        </button>
                    </>}
                >
                    <div>
                        {errorMsg && (
                            <div style={{ background: '#fff3cd', border: '1px solid #ffc107', padding: '3px 8px', fontSize: 11, color: '#664d03', marginBottom: 6 }}>
                                {errorMsg}
                            </div>
                        )}

                        {shadeModalNote && (
                            <div style={{ background: 'var(--terras-chip-amber-bg, #fff3cd)', border: '1px solid var(--terras-chip-amber-border, #ffc107)', borderRadius: CHIP_RADIUS, padding: '3px 8px', fontSize: 11, color: 'var(--terras-chip-amber-text, #664d03)', marginBottom: 6 }}>
                                {shadeModalNote}
                            </div>
                        )}

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px 12px', marginBottom: 8 }}>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: '#444' }}>Shade Result</span>
                                <select
                                    style={{ ...xpInput, height: 22 }}
                                    value={completeForm.shade_result}
                                    onChange={e => handleCompleteFormChange('shade_result', e.target.value)}
                                    disabled={shadeModalClosed || !canShade}
                                    autoFocus
                                >
                                    <option value="">-- select --</option>
                                    <option value="PASS">PASS</option>
                                    <option value="FAIL">FAIL</option>
                                    <option value="REWORK">REWORK</option>
                                </select>
                            </label>
                            {/* Read-only: the dyed lot is minted by the WO production log
                                (one lot per physical dye batch) and this run adopts it. */}
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                <span style={{ fontSize: 10, color: '#444' }}>Output Lot</span>
                                <span
                                    style={{ fontSize: 11, padding: '2px 4px', color: showCompleteModal.output_batch_number ? '#333' : '#888' }}
                                    title="The dyed lot is created when the work order's output is logged, and this run picks it up automatically — one lot per physical dye batch."
                                >
                                    {showCompleteModal.output_batch_number || 'set when the WO output is logged'}
                                </span>
                            </div>
                            <label style={{ display: 'flex', flexDirection: 'column', gap: 1, gridColumn: '1 / -1' }}>
                                <span style={{ fontSize: 10, color: '#444' }}>Shade Notes</span>
                                <textarea
                                    style={{ ...xpInput, height: 48, resize: 'vertical' }}
                                    value={completeForm.shade_notes}
                                    onChange={e => handleCompleteFormChange('shade_notes', e.target.value)}
                                    disabled={shadeModalClosed || !canShade}
                                    placeholder="optional notes"
                                />
                            </label>
                        </div>

                        {/* The bath as the floor recorded it. Read-only here: it is
                            corrected in the WO log, where the operator is standing. */}
                        <div style={{
                            ...({ border: '1px solid #7f9db9', background: 'white' }),
                            marginBottom: 6,
                        }}>
                            <div style={{
                                background: FORM_SECTION_BLUE, color: 'white', padding: '3px 8px',
                                fontFamily: xpFont, fontSize: 11, fontWeight: 'bold',
                            }}>Bath as Recorded</div>
                            <div style={{ padding: '5px 8px', display: 'flex', gap: 16, flexWrap: 'wrap', fontSize: 11}}>
                                <span>Volume Air: <strong>{showCompleteModal.volume_air_liters != null ? `${fmtDose(showCompleteModal.volume_air_liters, 1)} L` : '—'}</strong></span>
                                <span>Planned: <strong>{showCompleteModal.planned_volume_air_liters != null ? `${fmtDose(showCompleteModal.planned_volume_air_liters, 1)} L` : '—'}</strong></span>
                                <span>Substrate: <strong>{showCompleteModal.substrate_qty != null ? `${fmtDose(showCompleteModal.substrate_qty, 2)} kg` : '—'}</strong></span>
                                <span>Liquor Ratio: <strong>{showCompleteModal.liquor_ratio != null ? `1 : ${fmtDose(showCompleteModal.liquor_ratio, 2)}` : '—'}</strong></span>
                            </div>
                        </div>

                        {showCompleteModal.recipe_id && (
                            <DoseSheet
                                doses={completeDoses}
                                emptyHint={completeDoses
                                    ? 'This recipe has no chemical lines to weigh out.'
                                    : 'Loading the recipe...'}
                            />
                        )}

                        {/* What the vessel actually took, recorded with the output log.
                            Planned vs actual is the only dosing variance signal there
                            is, which is why it sits in front of QC. */}
                        <div style={{
                            ...({ border: '1px solid #7f9db9', background: 'white' }),
                            marginTop: 6,
                        }}>
                            <div style={{
                                background: FORM_SECTION_BLUE, color: 'white', padding: '3px 8px',
                                fontFamily: xpFont, fontSize: 11, fontWeight: 'bold',
                            }}>Chemicals Used</div>
                            {(showCompleteModal.chemicals ?? []).length === 0 ? (
                                <div style={{ padding: '6px 8px', color: '#888', fontSize: 11}}>
                                    Nothing recorded yet — the operator enters what went in with the
                                    work order&apos;s production log.
                                </div>
                            ) : (
                                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 11}}>
                                    <thead>
                                        <tr style={{ background: '#ece9d8', borderBottom: '1px solid #7f9db9' }}>
                                            <th style={{ ...subTh, textAlign: 'left' }}>Item</th>
                                            <th style={{ ...subTh, textAlign: 'right' }}>Planned</th>
                                            <th style={{ ...subTh, textAlign: 'right' }}>Actual</th>
                                            <th style={{ ...subTh, textAlign: 'right' }}>Variance</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {(showCompleteModal.chemicals ?? []).map((c: any, idx: number) => {
                                            const unit = doseUnitFor(completeDoses, String(c.item_id)) ?? '';
                                            const planned = Number(c.planned_qty ?? 0);
                                            const actual = Number(c.actual_qty ?? 0);
                                            const variance = actual - planned;
                                            return (
                                                <tr key={c.id ?? idx} style={lvSubRow(idx)}>
                                                    <td style={subTd}>
                                                        {c.item_name ?? items.find(it => String(it.id) === String(c.item_id))?.name ?? <Dash />}
                                                    </td>
                                                    <td style={{ ...subTd, textAlign: 'right', whiteSpace: 'nowrap', color: '#666' }}>
                                                        {fmtDose(planned, 3)}{unit ? ` ${unit}` : ''}
                                                    </td>
                                                    <td style={{ ...subTd, textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 'bold' }}>
                                                        {actual > 0 ? `${fmtDose(actual, 3)}${unit ? ` ${unit}` : ''}` : <Dash />}
                                                    </td>
                                                    <td style={{
                                                        ...subTd, textAlign: 'right', whiteSpace: 'nowrap',
                                                        color: actual <= 0 ? '#888' : Math.abs(variance) < 1e-9 ? '#666' : variance > 0 ? '#900' : '#1a5e1a',
                                                    }}>
                                                        {actual > 0 ? `${variance > 0 ? '+' : ''}${fmtDose(variance, 3)}` : '—'}
                                                    </td>
                                                </tr>
                                            );
                                        })}
                                    </tbody>
                                </table>
                            )}
                        </div>
                    </div>
                </ModalWrapper>
            )}

            {kartuCelup && (
                <DyeRecipePrintView
                    recipe={kartuCelup.recipe}
                    bath={kartuCelup.bath}
                    doses={kartuCelup.doses}
                    onClose={() => setKartuCelup(null)}
                />
            )}
        </div>
    );
}
