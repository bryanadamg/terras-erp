'use client';

import React from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { MobileShell as Shell } from '@bryanadamg/terras-ui/components/MobileShell';
import { MobileHeader, type MobileHeaderProps } from '@bryanadamg/terras-ui/components/MobileHeader';
import { HeaderButton, HeaderSelect } from '@bryanadamg/terras-ui/components/HeaderButton';
import LogoutButton from '@bryanadamg/terras-ui/components/LogoutButton';
import { useData } from '../../context/DataContext';
import { useUser } from '../../context/UserContext';
import { useLanguage } from '../../context/LanguageContext';
import { useTheme } from '../../context/ThemeContext';
import { navLabel, routeTitle, visibleSections } from '../shared/navConfig';
import { useTableCards } from './useTableCards';
import AppLoadBar from '../shared/AppLoadBar';
import PixelAvatar from '../shared/PixelAvatar';
import LiveFeedIndicator from '../shared/LiveFeedIndicator';

// terras-ui's phone shell: one MobileHeader band per screen, the cool phone
// ground, a light tab bar in the sidebar palette. `.terras-touch` sizes every
// classic component inside for a finger (44px fields, 16px input text so iOS
// doesn't zoom, stretched filter bars).
const TABS = [
    { id: 'home',       label: 'Home',       icon: 'bi-house-fill',    route: '/dashboard'     },
    { id: 'scan',       label: 'Scan',       icon: 'bi-qr-code-scan',  route: '/scanner'       },
    { id: 'production', label: 'Production', icon: 'bi-gear-fill',     route: '/work-orders'   },
    { id: 'stock',      label: 'Stock',      icon: 'bi-box-seam-fill', route: '/stock'         },
];

function getActiveTab(pathname: string): string {
    if (pathname === '/' || pathname === '/dashboard') return 'home';
    if (pathname === '/scanner') return 'scan';
    if (pathname === '/work-orders') return 'production';
    if (pathname === '/stock' || pathname === '/inventory') return 'stock';
    return '';
}

// `.terras-touch` makes the language select a 44px field; the two buttons match it.
const TOUCH_BTN: React.CSSProperties = { height: 44, minWidth: 44, borderRadius: 8, justifyContent: 'center' };

type ScreenHeaderSpec = Pick<MobileHeaderProps, 'title' | 'subtitle' | 'onBack' | 'right'>;
const ScreenHeaderContext = React.createContext<((spec: ScreenHeaderSpec | null) => void) | null>(null);

/**
 * A screen's own title / back / action. Inside the phone shell it takes over the
 * shell's one header band (so a scan terminal doesn't stack a second band under
 * the page title); outside it (the desktop /scanner) it renders that band itself.
 */
export function ScreenHeader(props: ScreenHeaderSpec) {
    const setSpec = React.useContext(ScreenHeaderContext);
    const { title, subtitle, onBack, right } = props;
    React.useEffect(() => {
        if (!setSpec) return;
        setSpec({ title, subtitle, onBack, right });
    }, [setSpec, title, subtitle, onBack, right]);
    React.useEffect(() => () => setSpec?.(null), [setSpec]);
    return setSpec ? null : <MobileHeader {...props} />;
}

export default function MobileShell({
    children,
    appName,
}: {
    children: React.ReactNode;
    appName?: string;
}) {
    const router = useRouter();
    const pathname = usePathname();
    const { currentUser, logout, hasPermission } = useUser();
    const { language, setLanguage, t } = useLanguage();
    const { uiStyle } = useTheme();
    const activeTab = getActiveTab(pathname);
    const [menuOpen, setMenuOpen] = React.useState(false);
    useTableCards();
    // The desktop loads a page's data when its sidebar link is hovered. A finger
    // never hovers, so here arriving is what loads it (the first page is loaded
    // by DataContext itself).
    const { fetchData } = useData();
    const loadedPath = React.useRef(pathname);
    React.useEffect(() => {
        if (loadedPath.current === pathname) return;
        loadedPath.current = pathname;
        fetchData(pathname.slice(1));
    }, [pathname, fetchData]);
    const [screen, setScreen] = React.useState<ScreenHeaderSpec | null>(null);

    const routeKey = !pathname || pathname === '/' ? 'dashboard' : pathname.substring(1).replace(/\//g, '-');

    const menuItem = (tab: string, label: string, icon: string) => ({
        key: tab,
        label,
        icon: <i className={`bi ${icon}`} style={{ fontSize: 16 }} aria-hidden="true" />,
        active: routeKey === tab,
        onClick: () => router.push(`/${tab}`),
    });

    const header = (
        <>
            <MobileHeader
                title={menuOpen ? t('menu') : screen?.title ?? routeTitle(routeKey, t)}
                subtitle={screen?.subtitle ?? (
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <img className="app-brand-icon" src="/icons/icon-192.png" alt="" data-no-tip
                            style={{ width: 14, height: 14, borderRadius: 3 }} />
                        {appName || 'Terras ERP'}
                        {/* The floor is exactly who needs to know the feed died. */}
                        <LiveFeedIndicator compact />
                    </span>
                )}
                onBack={screen?.onBack}
                right={screen?.right ?? (
                    <>
                        <HeaderSelect data-testid="language-select" value={language}
                            onChange={e => setLanguage(e.target.value as any)}>
                            <option value="en">EN</option>
                            <option value="id">ID</option>
                        </HeaderSelect>
                        <HeaderButton data-testid="user-dropdown" onClick={() => router.push('/settings')} title="Settings" style={TOUCH_BTN}
                            icon={<PixelAvatar avatarId={currentUser?.avatar_id} seed={currentUser?.username} template={currentUser?.role?.default_avatar_id} size={16} />}>
                            <span className="phone-hide" data-testid="username-display">{currentUser?.username}</span>
                        </HeaderButton>
                        <LogoutButton onClick={logout} aria-label="Logout" style={TOUCH_BTN}
                            icon={<i className="bi bi-box-arrow-right" aria-hidden="true" />}>{null}</LogoutButton>
                    </>
                )}
            />
            <AppLoadBar />
        </>
    );

    return (
        <ScreenHeaderContext.Provider value={setScreen}>
            <Shell
                // ui-style-* scopes terras-ui's classic tokens (toggle and button
                // fills) — without it a selected filter chip or a primary button
                // is white text on nothing, as the desktop's app-container provides it.
                className={`terras-touch ui-style-${uiStyle}`}
                header={header}
                pageKey={pathname}
                // Everything the desktop sidebar lists, under a Menu tab.
                menu={[
                    ...visibleSections(hasPermission).map(section => ({
                        key: section.key,
                        label: navLabel(t, section),
                        items: section.items.map(i => menuItem(i.tab, navLabel(t, i), i.icon)),
                    })),
                    { key: 'more', label: t('more'), items: [
                        menuItem('feedback', t('feedback_board'), 'bi-kanban'),
                        menuItem('settings', t('settings'), 'bi-gear'),
                    ] },
                ]}
                menuOpen={menuOpen}
                onMenuOpenChange={setMenuOpen}
                menuLabel={t('menu')}
                menuIcon={<i className="bi bi-list" style={{ fontSize: 20 }} aria-hidden="true" />}
                tabs={TABS.map(tab => ({
                    key: tab.id,
                    label: tab.label,
                    icon: <i className={`bi ${tab.icon}`} style={{ fontSize: 20 }} aria-hidden="true" />,
                    active: activeTab === tab.id,
                    onClick: () => router.push(tab.route),
                }))}
            >
                {children}
            </Shell>
        </ScreenHeaderContext.Provider>
    );
}
