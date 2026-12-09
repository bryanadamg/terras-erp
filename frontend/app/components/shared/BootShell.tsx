'use client';

import React from 'react';
import { BUTTON_RADIUS } from './xpTheme';
import { SkeletonBar } from '@bryanadamg/terras-ui/components/Skeleton';
import { SIDEBAR_BG } from './Sidebar';
import { NAV_SECTIONS } from './navConfig';

/**
 * App chrome, painted immediately while the session is still resolving.
 *
 * Shell-first instead of a blocking splash: the sidebar/header/content frame is
 * the same in every route and needs no auth to draw, so drawing it costs
 * nothing and the shell never "arrives" — only its contents do. That removes
 * the full-screen → full-app jump, and there is no layout shift because this
 * reuses MainLayout's own class names (`app-container`, `sidebar`,
 * `main-content`, `app-header`, `page-body`) and the same shell primitives a
 * real list route wears (`viewShellStyle` / `xpToolbar`), which
 * is also why both themes and the <768px off-canvas sidebar rules apply to it
 * for free.
 *
 * Shape comes from the real thing, not from hand-tuned numbers: the nav list is
 * generated off `NAV_SECTIONS` (static, no permissions needed) and the content
 * panel fills the viewport through `viewShellStyle('page')`, the same height
 * convention every top-level list route uses. A short floating box over a sea
 * of empty page is what this replaced.
 *
 * Deliberately not interactive: nav rows are placeholders, not disabled real
 * links, because permissions aren't known yet and a nav that reshuffles once
 * they load is worse than one that fades in already correct.
 *
 * BootSplash still covers the case with no chrome to draw (login, Electron cold
 * start). This covers every authenticated route.
 *
 * Exported as the two chrome pieces, not one wrapper: MainLayout swaps them for
 * the real Sidebar/header in place, so the route under `page-body` keeps its
 * tree position across the boot → ready swap. A wrapper component returned
 * instead of the real layout changes the root element type, which unmounted
 * and remounted every page on cold start — a second skeleton and a second
 * round of fetches.
 */

// terras-ui's sidebar tokens (fallbacks = its defaults), so a palette bump
// reaches the boot frame too instead of leaving it on the old XP blues.
const tv = (name: string, fallback: string) => `var(--terras-sidebar-${name}, ${fallback})`;
const SUB_BG = tv('sub-bg', '#eef2f9');

// Deterministic label widths — a fixed cycle, not Math.random(), so nothing
// reshuffles between the SSR pass and hydration.
const NAV_WIDTHS = ['64%', '48%', '72%', '55%', '68%', '43%', '76%', '52%', '60%', '45%'];
const navWidth = (i: number) => NAV_WIDTHS[i % NAV_WIDTHS.length];

function NavRow({ i, sub }: { i: number; sub?: boolean }) {
    return (
        <div
            className="boot-row"
            style={{
                display: 'flex', alignItems: 'center', gap: 5,
                padding: sub ? '4px 8px 4px 22px' : '5px 8px 5px 14px',
                background: sub ? SUB_BG : 'transparent',
                borderLeft: '3px solid transparent',
                borderBottom: `1px solid ${tv('item-border', '#e3e8f1')}`,
                height: sub ? 22 : 24,
            }}
        >
            <SkeletonBar width={14} height={11} />
            <div className="boot-label"><SkeletonBar width={navWidth(i)} height={8} /></div>
        </div>
    );
}

/** Placeholder for `<Sidebar>` — same class, palette and brand block. */
export function BootSidebar({ appName = 'Terras ERP' }: { appName?: string }) {
    return (
        // `is-boot`: globals.css draws it as the 44px rail unless <html> carries
        // data-sidebar-pinned (set before paint by SIDEBAR_PIN_BOOT), hiding the
        // `boot-label` bars and centring what's left, as the real rail does.
        <div
            className="sidebar is-boot"
            style={{ background: SIDEBAR_BG, display: 'flex', flexDirection: 'column' }}
        >
            {/* Same brand block as Sidebar.tsx: real height var, real colors, the
                actual icon asset (a static file, so it needs no auth to draw). */}
            <div
                className="boot-brand"
                style={{
                    background: 'var(--xp-title-flat)',
                    padding: '0 10px',
                    borderBottom: '1px solid var(--xp-title-blue-border)',
                    boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.3)',
                    display: 'flex', alignItems: 'center', flexShrink: 0,
                    height: 'var(--app-header-h)',
                }}
            >
                <img
                    className="app-brand-icon"
                    src="/icons/icon-192.png"
                    alt={appName}
                    style={{
                        width: 20,
                        height: 20,
                        flexShrink: 0,
                        borderRadius: 3,
                    }}
                />
            </div>

            <div style={{ flex: 1, overflow: 'hidden' }}>
                {/* QUICK SCAN button block */}
                <div style={{ padding: '8px 8px 4px' }}>
                    <div
                        className="xp-skel"
                        style={{ height: 24, width: '100%', borderRadius: BUTTON_RADIUS }}
                    />
                </div>

                <NavRow i={0} />

                {NAV_SECTIONS.map((section, s) => (
                    <React.Fragment key={section.key}>
                        <div
                            className="boot-row"
                            style={{
                                background: tv('section-bg', '#1f4fd1'),
                                padding: '4px 8px',
                                borderTop: `1px solid ${tv('section-border-top', '#5f80d6')}`,
                                borderBottom: `1px solid ${tv('section-border-bottom', '#10276b')}`,
                                display: 'flex', alignItems: 'center', gap: 5,
                                height: 20,
                            }}
                        >
                            <div className="boot-label"><SkeletonBar width={72} height={7} /></div>
                        </div>
                        {section.items.map((item, i) => (
                            <NavRow key={item.tab} i={s + i + 1} sub />
                        ))}
                    </React.Fragment>
                ))}
            </div>

            {/* Footer ID card — same band as Sidebar's, so the bottom edge
                doesn't jump when the real user card arrives. */}
            <div
                style={{
                    background: tv('footer-bg', '#eceff6'),
                    borderTop: `1px solid ${tv('footer-border', '#d3dae8')}`,
                    padding: '6px 8px',
                    flexShrink: 0,
                    display: 'flex', alignItems: 'center', gap: 7,
                }}
            >
                <SkeletonBar width={30} height={30} />
                <div className="boot-label-block" style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <SkeletonBar width="70%" height={8} />
                    <SkeletonBar width="40%" height={7} />
                </div>
            </div>
        </div>
    );
}

/** Placeholder for the app header strip. */
export function BootHeader() {
    return (
        <div
            className="app-header sticky-top bg-white border-bottom shadow-sm px-4 d-flex justify-content-between align-items-center no-print classic-header"
        >
            <SkeletonBar width={160} height={9} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <SkeletonBar width={28} height={16} />
                <SkeletonBar width={40} height={16} />
                <SkeletonBar width={90} height={16} />
            </div>
        </div>
    );
}
