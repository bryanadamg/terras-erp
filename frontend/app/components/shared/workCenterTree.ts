import type { TabDef } from './Tabs';
// Work-center tree helpers (TYPE -> GROUP -> MACHINE).
//
// The GROUP tier is optional, so depth cannot be read off parent_id: a group and a
// machine both have a parent. Every picker/tree must ask node_type instead —
// `wc.parent_id ? machine : group` was correct only while the tree had two levels.
// Rows written before the group tier existed have no node_type; for them the old
// rule is still the right answer, which is what the fallback below encodes.

type WCNodeType = 'TYPE' | 'GROUP' | 'MACHINE';

const wcNodeType = (wc: any): WCNodeType =>
    String(wc?.node_type || (wc?.parent_id ? 'MACHINE' : 'TYPE')).toUpperCase() as WCNodeType;

export const isMachineWC = (wc: any) => wcNodeType(wc) === 'MACHINE';
export const isTypeWC = (wc: any) => wcNodeType(wc) === 'TYPE';
/** TYPE or GROUP — anything that holds other work centers. */
export const isContainerWC = (wc: any) => !isMachineWC(wc);

/** Direct children of a node, optionally restricted to one level. */
export const childrenOfWC = (workCenters: any[], parentId: string, level?: WCNodeType) =>
    (workCenters || []).filter((wc: any) =>
        String(wc.parent_id || '') === String(parentId) && (!level || wcNodeType(wc) === level));

/**
 * The center type a node runs under. Machines usually carry their own `center_type`,
 * but rows created through the tree UI can leave it blank and inherit it from the
 * GROUP/TYPE above — so walk up until one is found. Returns '' when nothing declares it.
 */
export function centerTypeOfWC(workCenters: any[], wc: any): string {
    const byId = new Map((workCenters || []).map((w: any) => [String(w.id), w]));
    let node: any = wc;
    const seen = new Set<string>();
    while (node && !seen.has(String(node.id))) {
        seen.add(String(node.id));
        const t = String(node.center_type || '').toUpperCase();
        if (t) return t;
        node = node.parent_id ? byId.get(String(node.parent_id)) : null;
    }
    return '';
}

/** Every MACHINE under a node, at any depth (a TYPE's machines may sit behind a GROUP). */
export function machinesUnderWC(workCenters: any[], rootId: string): any[] {
    const out: any[] = [];
    const seen = new Set<string>();
    const walk = (id: string) => {
        if (seen.has(id)) return;
        seen.add(id);
        for (const wc of (workCenters || [])) {
            if (String(wc.parent_id || '') !== String(id)) continue;
            if (isMachineWC(wc)) out.push(wc);
            else walk(String(wc.id));
        }
    };
    walk(String(rootId));
    return out;
}

/**
 * Machines a WO may be logged on — its process, not the whole plant: a WEAVING WO
 * may only be logged on a loom. Preferred scope is the subtree of the WO's own work
 * center (a TYPE/GROUP row when the WO was cut without a machine) — that's exactly
 * the bank the planner locked it to. Falls back to every machine of the same center
 * type when the WO already names a machine or its row is missing.
 * `label` names the scope actually applied, not the one that was tried first.
 */
export function machineScopeForWO(workCenters: any[], woWc: any, type: string): { list: any[]; label: string } {
    const all = (workCenters || []).filter((wc: any) => isMachineWC(wc));
    if (woWc && isContainerWC(woWc)) {
        const under = machinesUnderWC(workCenters || [], woWc.id);
        if (under.length) return { list: under, label: woWc.name || type };
    }
    if (!type) return { list: all, label: '' };
    const matching = all.filter((wc: any) => centerTypeOfWC(workCenters || [], wc) === type);
    // Never hand back an empty list — an unfilterable picker beats an unusable one.
    return matching.length ? { list: matching, label: type } : { list: all, label: '' };
}

/** Picker option shape shared by SearchableSelect machine pickers. */
type WCOption = { value: string; label: string; subLabel?: string };

/** Name-sorted (natural order, so LOOM-10 follows LOOM-9) picker options. */
export const toMachineOptions = (list: any[]): WCOption[] =>
    (list || [])
        .slice()
        .sort((a: any, b: any) => String(a.name || '').localeCompare(
            String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' }))
        .map((wc: any) => ({ value: String(wc.id), label: wc.name, subLabel: wc.code }));

/**
 * Machines that run under one centre type (e.g. 'PACKING'), read through
 * `centerTypeOfWC` so a machine inherits its TYPE's. Strict: a plant that has not
 * declared the type gets an empty list, not every machine — a packing picker
 * offering looms is worse than none (the machine is optional on every caller).
 */
export function machinesOfCenterType(workCenters: any[], type: string): any[] {
    const machines = (workCenters || []).filter((wc: any) => isMachineWC(wc));
    const t = String(type || '').toUpperCase();
    if (!t) return machines;
    return machines.filter((wc: any) => centerTypeOfWC(workCenters || [], wc) === t);
}

// ─────────────────────────────────────────────────────────────────────────────
// Staging by work-center type
//
// A WO stages the materials of its routing step, but WOs are cut without a
// bom_operation_id all the time — the backend then resolves the step's materials
// by work-centre TYPE instead (`_wo_step_components` layer 2). These lists say
// which types that fallback covers, so the Stage buttons appear for exactly the
// WOs the backend can actually stage. They were four copied literal arrays; a
// type added to one and missed in another is why this is one constant.
// ─────────────────────────────────────────────────────────────────────────────

/** Loom-like types — mount warp beams, log GRG- greige lots, show on the Weaving
 *  Monitor. KNITTING covers crochet machines. Mirrors backend beam_service.WEAVING_TYPES. */
export const LOOM_WC_TYPES = ['WEAVING', 'TENUN', 'KNITTING'];
export const isLoomType = (t?: string | null) => LOOM_WC_TYPES.includes((t || '').trim().toUpperCase());

/** Types whose WOs can stage without an explicit routing step. */
const STAGE_WC_TYPES = [...LOOM_WC_TYPES, 'DYEING', 'CELUP', 'SETTING'];

/**
 * Types whose input arrives as labelled, individually-numbered units, so the floor
 * scans lot QRs instead of typing them: greige into dyeing, dyed lots into setting,
 * warp beams (and weft lots) into weaving. Every unit here carries a printed lot
 * number, which is the only requirement — the scan modal then branches per row:
 *
 *  - bag/cone lot (`is_beam` false) — kg move, split for a partial bag;
 *  - warp beam (`is_beam` true)     — whole beam, mounted on the MACHINE in pcs,
 *                                     never split, never pegged to the WO.
 *
 * WEAVING is in this list and NOT because a beam is a bag: beams got scannable
 * `BM-` lot numbers at BEAMING completion all along, so the only thing that was
 * missing was the branch. See BagScanStageModal.
 */
export const SCAN_STAGE_WC_TYPES = ['DYEING', 'CELUP', 'SETTING', ...LOOM_WC_TYPES];

const wcType = (wo: any) => String(wo?.work_center_type || '').toUpperCase();

/** WO has materials to stage: an explicit step, or a type the backend resolves. */
export const woHasStaging = (wo: any) =>
    !!(wo?.bom_operation_id || STAGE_WC_TYPES.includes(wcType(wo)));

/** WO stages by scanning printed lot labels rather than picking lots by hand. */
export const woScanStages = (wo: any) => SCAN_STAGE_WC_TYPES.includes(wcType(wo));

// Shop-floor order: yarn → loom → vessel → stenter → carton. Types not listed sort after.
const CENTER_TYPE_FLOW = ['COVERING', 'BEAMING', 'KNITTING', 'WEAVING', 'TENUN', 'DYEING', 'CELUP', 'SETTING', 'FINISHING', 'CUTTING', 'PACKING', 'GENERAL'];
export const centerTypeRank = (t?: string | null) => {
    const i = CENTER_TYPE_FLOW.indexOf((t || '').trim().toUpperCase());
    return i < 0 ? CENTER_TYPE_FLOW.length : i;
};

// Icons only — WorkCenter carries no icon field. Unlisted types get a gear.
const CENTER_TYPE_ICON: Record<string, string> = {
    COVERING: 'bi-bullseye', BEAMING: 'bi-record-circle', KNITTING: 'bi-diagram-3', WEAVING: 'bi-layers',
    DYEING: 'bi-droplet-half', SETTING: 'bi-thermometer-half', FINISHING: 'bi-check2-circle',
    CUTTING: 'bi-scissors', PACKING: 'bi-box-seam', GENERAL: 'bi-gear',
};

/** One tab per center type in the work-center master, in shop-floor order, labelled
 *  with the TYPE node's own name from Routing — so a type the client adds gets a tab
 *  everywhere at once. Shared by Work Orders, Work Queue and Lots. */
export const centerTypeTabs = (workCenters: any[] | null | undefined): TabDef<string>[] => {
    const names = new Map<string, string>();
    (workCenters || []).forEach((wc: any) => {
        const t = (wc.center_type || '').trim().toUpperCase();
        if (t && (!names.has(t) || isTypeWC(wc))) names.set(t, isTypeWC(wc) && wc.name ? wc.name : t);
    });
    return Array.from(names.keys())
        .sort((a, b) => centerTypeRank(a) - centerTypeRank(b) || a.localeCompare(b))
        .map(t => ({ key: t, label: names.get(t)!, icon: CENTER_TYPE_ICON[t] || 'bi-gear' }));
};

export const ALL_TYPES_TAB: TabDef<string> = { key: 'ALL', label: 'All', icon: 'bi-collection' };
