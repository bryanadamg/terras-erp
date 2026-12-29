import { useState, useRef, useLayoutEffect, useEffect } from 'react';
import TerrasSidebar, { IdentityCard, SidebarAction } from '@bryanadamg/terras-ui/components/Sidebar';
import { useLanguage } from '../../context/LanguageContext';
import { useUser } from '../../context/UserContext';
import { NAV_SECTIONS, navLabel, leafPermissions } from './navConfig';
import { xpFont } from './xpTheme';
import PixelAvatar from './PixelAvatar';
import { SIDEBAR_PIN_KEY } from './sidebarPin';

interface SidebarProps {
  activeTab: string;
  setActiveTab: (tab: string) => void;
  onTabHover?: (tab: string) => void;
  appName: string;
  isOpen?: boolean;
}

// Exported so BootShell (the pre-auth skeleton reusing this same layout) can
// paint the identical colors instead of drifting out of sync with a second
// hand-rolled palette. Read from terras-ui's tokens so a palette bump follows.
export const SIDEBAR_BG = 'var(--terras-sidebar-bg, #f6f8fc)';

// The shell's motion curve (globals.css --terras-sidebar-motion), shared with
// the package's own glide so the credit line fades with the rail.
const GLIDE = 'var(--terras-sidebar-motion, 0.12s)';

function readPinned(): boolean {
  if (typeof window === 'undefined') return false;
  return document.documentElement.hasAttribute('data-sidebar-pinned');
}

/**
 * erp's nav on terras-ui's Sidebar, the same component sku and crm use. This
 * file keeps what is erp's: the nav tree, permissions, i18n, the hover
 * prefetch, Quick Scan, the credit line and the ID card. The rail itself
 * (brand band, rows, section bands, footer strip) is the package's.
 *
 * The `.sidebar` wrapper stays: globals.css positions it (fixed, full height,
 * 200px, the mobile slide-in) and hides it in print, and BootShell paints the
 * same class while booting.
 */
export default function Sidebar({ activeTab, setActiveTab, onTabHover, appName, isOpen }: SidebarProps) {
  const { t } = useLanguage();
  const { currentUser, hasPermission } = useUser();
  const navRef = useRef<HTMLElement>(null);
  // Proximity growth is written straight onto the wrapper as --rail-approach,
  // not through state: it changes on every pointer move in the zone and only
  // the width rule in globals.css reads it.
  const wrapperRef = useRef<HTMLDivElement>(null);

  // The boot script already settled the stored choice (default: pinned) onto <html>.
  const [pinned, setPinned] = useState(readPinned);
  // Drawn width, as the package reports it (pinned, or hover-opened). The
  // `is-rail` class off it is what globals.css sizes the shell from.
  const [expanded, setExpanded] = useState(pinned);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-sidebar-pinned', pinned);
  }, [pinned]);
  const togglePinned = () => setPinned((p) => {
    try { localStorage.setItem(SIDEBAR_PIN_KEY, p ? '0' : '1'); } catch {}
    return !p;
  });

  // Persist scroll position
  useLayoutEffect(() => {
    const savedScroll = sessionStorage.getItem('terras_sidebar_scroll');
    if (savedScroll && navRef.current) {
      navRef.current.scrollTop = parseInt(savedScroll, 10);
    }
  }, []);

  const handleScroll = () => {
    if (navRef.current) {
      sessionStorage.setItem('terras_sidebar_scroll', navRef.current.scrollTop.toString());
    }
  };

  const prefetchTimer = useRef<any>(null);
  // Debounced prefetch of the hovered tab's data, so the fetch overlaps the
  // hover→click gap. Debounce avoids firing on fast mouse traversal — only a
  // deliberate pause triggers it. fetchData dedupes, so the later click/page-mount
  // fetch joins this in-flight request instead of repeating it.
  const prefetch = (key: string) => ({
    onMouseEnter: () => {
      if (onTabHover) {
        if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
        prefetchTimer.current = setTimeout(() => onTabHover(key), 180);
      }
    },
    onMouseLeave: () => {
      if (prefetchTimer.current) clearTimeout(prefetchTimer.current);
    },
  });

  const go = (tab: string) => {
    setActiveTab(tab);
    if (onTabHover) onTabHover(tab);
  };

  const navItem = (tab: string, label: string, icon: string, sub = false) => ({
    key: tab,
    label,
    // Its own 12px line box: the package centres icons in a line-height-0 slot,
    // which would drop erp's row height by ~2px.
    icon: (
      <span style={{ width: 14, textAlign: 'center', fontSize: 12, lineHeight: 1.5 }}>
        <i className={`bi ${icon}`} />
      </span>
    ),
    sub,
    active: activeTab === tab,
    onClick: () => go(tab),
    ...prefetch(tab),
  });

  const sections = NAV_SECTIONS.flatMap((section) => {
    if (section.permissions && !section.permissions.some((p) => hasPermission(p))) return [];
    const visibleItems = section.items.filter((i) => {
      const codes = leafPermissions(i);
      return codes.length === 0 || codes.some((p) => hasPermission(p));
    });
    if (visibleItems.length === 0) return [];
    // The band navigates to the section's home mini-dashboard. It lights when
    // that page is open; the package also lights it while any child row is.
    const navKey = `sections/${section.key}`;
    return [{
      key: section.key,
      label: navLabel(t, section),
      // erp's band reads "<i/> LABEL": an inline icon and a space, not the
      // package's 5px flex gap. Rebuilt here (nbsp, so it isn't collapsed, and
      // the gap cancelled) so the label sits where it always has. One version in
      // both states — swapping it as the rail opened made the icon jump.
      icon: (
        <span style={{ marginRight: -5 }}>
          <i className={`bi ${section.icon}`} />{'\u00a0'}
        </span>
      ),
      right: <i className="bi bi-chevron-right" style={{ fontSize: 9, opacity: 0.7 }} aria-hidden="true" />,
      active: activeTab === `sections-${section.key}`,
      onClick: () => setActiveTab(navKey),
      ...prefetch(navKey),
      items: visibleItems.map((i) => navItem(i.tab, navLabel(t, i), i.icon, true)),
    }];
  });

  return (
    <div
      ref={wrapperRef}
      className={`sidebar${expanded ? '' : ' is-rail'}${isOpen ? ' mobile-open' : ''}`}
      style={{ background: SIDEBAR_BG, display: 'flex' }}
    >
      <TerrasSidebar
        expandOnHover
        // From 48px out the rail grows toward the cursor, in step with how close
        // it is (--rail-approach, up to 20px, over the gutter — the table does
        // not move), and opens outright once it meets it. A cursor heading for
        // it at speed opens it at once; one slowing into the table's first
        // column beside it only sees the small growth.
        approachDistance={48}
        onApproach={(p) => wrapperRef.current?.style.setProperty('--rail-approach', String(p))}
        collapsed={!pinned}
        onToggleCollapsed={togglePinned}
        // The band's pin: tilted outline = not pinned (hover rail), upright and
        // filled = pinned. Same metaphor as a pinned tab or note.
        pinIcon={({ pinned: isPinned }) => (
          <i className={`bi ${isPinned ? 'bi-pin-fill' : 'bi-pin-angle'}`} style={{ fontSize: 11 }} aria-hidden="true" />
        )}
        onExpandedChange={setExpanded}
        // The `.sidebar` wrapper owns the width (globals.css animates it from
        // `is-rail`); the package fills it in both states.
        width="100%"
        collapsedWidth="100%"
        // The `.sidebar` wrapper draws the right edge (globals.css); a second
        // one here would double it.
        style={{ borderRight: 'none' }}
        brandIcon={
          <img
            className="app-brand-icon"
            src="/icons/icon-192.png"
            alt={appName}
            data-no-tip
            style={{ width: 20, height: 20, flexShrink: 0, borderRadius: 3 }}
          />
        }
        navRef={navRef}
        onNavScroll={handleScroll}
        top={({ collapsed }) => (
          <SidebarAction
            collapsed={collapsed}
            active={activeTab === 'scanner'}
            icon={<i className="bi bi-qr-code-scan" />}
            onClick={() => setActiveTab('scanner')}
            {...prefetch('scanner')}
          >
            Quick Scan
          </SidebarAction>
        )}
        // Feedback board: open to every user, so it sits beside Dashboard rather than
        // in a permission-gated section.
        items={[
          navItem('dashboard', t('dashboard') || 'Dashboard', 'bi-house-door'),
          navItem('feedback', t('feedback_board'), 'bi-kanban'),
        ]}
        sections={sections}
        // Rides at the end of the nav list, so the footer holds nothing but the
        // user card.
        navEnd={({ collapsed }) => (
          <div style={{ padding: '10px 8px 12px', textAlign: 'center', whiteSpace: 'nowrap', overflow: 'hidden' }}>
            <small style={{ fontSize: 9, color: '#6070a0', fontFamily: xpFont, opacity: collapsed ? 0 : 1, transition: `opacity ${GLIDE}` }}>
              {t('powered_by') || 'Powered by'} Terras ERP v{process.env.NEXT_PUBLIC_APP_VERSION}
            </small>
          </div>
        )}
        // Sole entry point to Settings — open to every user; the page itself
        // gates its admin-only tabs (Database & Backups, Access Control) via
        // hasPermission('admin.access'). On the rail only the face is left.
        footer={({ collapsed }) => (
          <IdentityCard
            data-testid="user-dropdown"
            collapsed={collapsed}
            active={activeTab === 'settings'}
            name={<span data-testid="username-display">{currentUser?.full_name || currentUser?.username}</span>}
            role={currentUser?.role?.name || '—'}
            avatar={
              <PixelAvatar
                avatarId={currentUser?.avatar_id}
                seed={currentUser?.username}
                template={currentUser?.role?.default_avatar_id}
                size={24}
              />
            }
            icon={<i className="bi bi-gear-fill" />}
            title={collapsed ? `${currentUser?.full_name || currentUser?.username || ''} — Settings` : undefined}
            onClick={() => setActiveTab('settings')}
            {...prefetch('settings')}
          />
        )}
      />
    </div>
  );
}
