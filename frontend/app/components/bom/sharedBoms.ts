/** Who else a BOM edit reaches, and what has to be copied to keep it to one product. */
export interface BomRef { id: string; code: string }
interface TreeNode { id: string; bomId?: string; lines: { subBOM?: TreeNode }[] }

/**
 * Per existing BOM below the root: the BOMs outside this branch that change with it —
 * its own other parents, plus those of every level above it (a yarn used by one beam
 * still reaches six greiges when that beam is shared by six). Levels under a node
 * `isLocked` accepts are left out: nothing is written there.
 */
export function otherUsers(
    root: TreeNode, usedBy: Map<string, BomRef[]>, isLocked: (n: any) => boolean = () => false,
): Map<string, BomRef[]> {
    const out = new Map<string, BomRef[]>();
    const walk = (node: TreeNode, parent: TreeNode | null, above: BomRef[]) => {
        if (parent && isLocked(node)) return;
        let reach = above;
        if (parent && node.bomId) {
            const own = (usedBy.get(node.bomId) || []).filter(p => p.id !== parent.bomId);
            reach = [...above, ...own.filter(p => !above.some(a => a.id === p.id))];
            out.set(node.id, reach);
        }
        node.lines.forEach(l => { if (l.subBOM) walk(l.subBOM, node, reach); });
    };
    walk(root, null, []);
    return out;
}

/**
 * The nodes to write as new BOMs: the `chosen` ones, plus each shared level above them —
 * the parent has to name the copy, and a shared parent can't without taking the other
 * products along. Levels nobody else uses are updated in place.
 */
export function nodesToCopy(root: TreeNode, others: Map<string, BomRef[]>, chosen: Set<string>): Set<string> {
    const out = new Set<string>();
    const walk = (node: TreeNode): boolean => {
        let below = false;
        node.lines.forEach(l => { if (l.subBOM && walk(l.subBOM)) below = true; });
        const copies = below || chosen.has(node.id);
        if (copies && others.get(node.id)?.length) out.add(node.id);
        return copies;
    };
    walk(root);
    return out;
}
