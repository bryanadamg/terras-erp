'use client';

import { useMemo } from 'react';
import { PermissionPicker, PermissionSection } from '@bryanadamg/terras-ui/components/Permissions';
import { PERMISSION_MATRIX, RESOURCE_ACTIONS, permissionCode, PermissionScope } from '../shared/permissionMatrix';

export interface PermissionOption {
    id: string;
    code: string;
    description: string;
}

const SCOPE_BADGE: Record<PermissionScope, string> = {
    category: 'by category',
    location: 'by location',
    work_center_type: 'by station type',
};

/**
 * The role/user permission grid — terras-ui's `PermissionPicker` fed this app's
 * `PERMISSION_MATRIX`, keyed by permission id. Its default `viewRequires` rule is
 * this app's: `<resource>.view` is the base read grant the route guard and list
 * GETs check, so granting any action grants view, and view stays locked on while
 * a sibling action is granted. `disabledIds` are role-inherited grants a direct
 * user override can't remove.
 */
export default function PermissionsPicker({
    allPermissions, selectedIds, onChange, disabledIds,
}: {
    allPermissions: PermissionOption[];
    selectedIds: string[];
    onChange: (ids: string[]) => void;
    disabledIds?: string[];
}) {
    const sections = useMemo<PermissionSection[]>(() => {
        const idByCode = new Map(allPermissions.map(p => [p.code, p.id]));
        return PERMISSION_MATRIX.map(section => ({
            key: section.section,
            title: section.section,
            rows: section.resources.map(r => ({
                key: r.resource,
                label: r.label,
                hint: r.scope ? ([] as PermissionScope[]).concat(r.scope).map(s => SCOPE_BADGE[s]).join(' & ') : undefined,
                actions: (RESOURCE_ACTIONS[r.resource] || []).flatMap(a => {
                    const code = permissionCode(r.resource, a.code);
                    const id = idByCode.get(code);
                    return id ? [{ value: id, label: a.label, code }] : [];
                }),
            })),
        }));
    }, [allPermissions]);

    return <PermissionPicker sections={sections} value={selectedIds} onChange={onChange} locked={disabledIds} />;
}
