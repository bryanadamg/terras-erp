'use client';

import React from 'react';
import { xpFont, CHIP_RADIUS, familyTint } from '../shared/xpTheme';
import { groupPermissionsBySection } from '../shared/permissionMatrix';
import { PermissionOption } from './PermissionsPicker';

/**
 * App-specific pieces for the Settings list/detail screens. The frame itself
 * (MasterDetail, its rows and groups, DetailSection, Callout) is terras-ui's
 * `components/MasterDetail`; what stays here knows about ERP permissions.
 */

export const isAdminPerms = (perms: { code: string }[]) => perms.some(p => p.code === 'admin.access');

export interface SectionCoverage { section: string; granted: number; total: number }

/** Granted-of-total per permission-matrix section, in matrix order. */
export function sectionCoverage(granted: { code: string }[], allPermissions: PermissionOption[]): SectionCoverage[] {
    const grantedBy = new Map(groupPermissionsBySection(granted).map(s => [s.section, s.permissions.length]));
    return groupPermissionsBySection(allPermissions)
        .map(s => ({ section: s.section, granted: grantedBy.get(s.section) || 0, total: s.permissions.length }))
        // "Other" is codes outside the matrix (admin.access …) — only worth a pill when granted.
        .filter(c => c.section !== 'Other' || c.granted > 0);
}

const heat = (f: number) => f <= 0 ? '#fff' : f >= 1 ? '#1c4a96' : f >= 0.6 ? '#4a7bd0' : f >= 0.3 ? '#8fb0e6' : '#cbdaf3';

/** One square per section, shaded by coverage — a role's shape at list-row size. */
export function CoverageStrip({ coverage }: { coverage: SectionCoverage[] }) {
    return (
        <span style={{ display: 'inline-flex', gap: 2, verticalAlign: 'middle' }}>
            {coverage.map(c => (
                <i key={c.section} title={`${c.section}: ${c.granted}/${c.total}`} style={{
                    width: 10, height: 10, display: 'inline-block',
                    border: '1px solid #b7b3a6', background: heat(c.total ? c.granted / c.total : 0),
                }} />
            ))}
        </span>
    );
}

/** Section name + bar + count, the detail-pane version of `CoverageStrip`. */
export function CoveragePills({ coverage }: { coverage: SectionCoverage[] }) {
    return (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {coverage.map(c => (
                <span key={c.section} style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 7px',
                    border: '1px solid #c8c4b6', background: '#faf9f4', borderRadius: CHIP_RADIUS,
                    fontFamily: xpFont, fontSize: 10, opacity: c.granted ? 1 : 0.45,
                }}>
                    {c.section}
                    <span style={{ width: 44, height: 6, border: '1px solid #b7b3a6', background: '#e4e1d6', position: 'relative' }}>
                        <span style={{ position: 'absolute', inset: 0, width: `${c.total ? 100 * c.granted / c.total : 0}%`, background: '#316ac5' }} />
                    </span>
                    <span style={{ color: '#555', fontVariantNumeric: 'tabular-nums' }}>{c.granted}/{c.total}</span>
                </span>
            ))}
        </div>
    );
}

/** Small tinted label — list-row flags ("No role", "Inactive"). */
export function Flag({ tone, icon, children, title }: {
    tone: 'amber' | 'gray' | 'blue' | 'green' | 'red'; icon?: string; children: React.ReactNode; title?: string;
}) {
    const t = familyTint(tone);
    return (
        <span title={title} style={{
            display: 'inline-flex', alignItems: 'center', gap: 3, whiteSpace: 'nowrap',
            background: t.background, border: `1px solid ${t.borderColor}`, color: t.color,
            borderRadius: CHIP_RADIUS, padding: '0 5px', fontFamily: xpFont, fontSize: 9, fontWeight: 'bold', lineHeight: '15px',
        }}>
            {icon && <i className={`bi ${icon}`} />}{children}
        </span>
    );
}

/** Green/red/grey status dot; null = still checking. */
export function StatusDot({ ok }: { ok: boolean | null }) {
    return <span style={{
        width: 8, height: 8, borderRadius: '50%', flexShrink: 0, display: 'inline-block',
        background: ok === null ? '#aaa' : ok ? '#4caf50' : '#e53935',
    }} />;
}

/** "3h ago" / "2 mo ago"; exact time goes in a title beside it. */
export function relativeTime(iso?: string | null, now = Date.now()): string {
    if (!iso) return 'Never';
    const min = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60000));
    if (min < 1) return 'just now';
    if (min < 60) return `${min} min ago`;
    const h = Math.round(min / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    if (d < 30) return `${d}d ago`;
    const mo = Math.round(d / 30);
    return mo < 12 ? `${mo} mo ago` : `${Math.round(mo / 12)}y ago`;
}

interface Permission { id: string; code: string; description: string }

/** Role-inherited plus direct grants, each once, direct ones flagged `_direct`. */
export function effectivePermissionList(rolePermissions: Permission[], directPermissions: Permission[]) {
    const directIds = new Set(directPermissions.map(p => p.id));
    return [
        ...rolePermissions.filter(p => !directIds.has(p.id)).map(p => ({ ...p, _direct: false })),
        ...directPermissions.map(p => ({ ...p, _direct: true })),
    ];
}

/** Jaccard overlap between two permission sets (0..1) and the shared count. */
export function permissionOverlap(a: { id: string }[], b: { id: string }[]): { shared: number; score: number } {
    const bIds = new Set(b.map(p => p.id));
    const shared = a.filter(p => bIds.has(p.id)).length;
    const union = a.length + b.length - shared;
    return { shared, score: union ? shared / union : 0 };
}
