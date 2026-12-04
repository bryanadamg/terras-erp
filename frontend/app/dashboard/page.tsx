'use client';

import DashboardView from '../components/dashboard/DashboardView';
import FloorView from '../components/dashboard/FloorView';
import { Tabs } from '../components/shared/Tabs';
import MobileDashboardView from '../components/mobile/DashboardView';
import { useEffect, useState } from 'react';
import { useData } from '../context/DataContext';
import { useUser } from '../context/UserContext';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import { useLanguage } from '../context/LanguageContext';
import { ShellWindow, scrollAreaStyle } from '../components/shared/shellTheme';

export default function DashboardPage() {
    const {
        items, stockBalance, dashboardWorkOrders, salesOrders, dashboardKPIs,
        dashboardSummary, dashboardOutlook, dashboardKpiHistory, itemIndex, loading, fetchData,
    } = useData();
    const { currentUser } = useUser();
    const isMobile = useIsMobile();
    const { t } = useLanguage();
    // Floor plan rides alongside the old dashboard until it replaces it.
    const [view, setView] = useState<'overview' | 'floor'>('overview');

    // Login sets currentUser while the URL is still /login, so DataContext's
    // first fetch targets 'login' and skips every dashboard payload; the
    // router.push that follows fetches nothing. Ask for it here. fetchData
    // dedupes in-flight targets, so a sidebar click or cold start that already
    // asked costs no second round-trip.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (currentUser) fetchData('dashboard'); }, [currentUser]);

    if (isMobile) {
        return (
            <MobileDashboardView
                items={items}
                stockBalance={stockBalance}
                workOrders={dashboardWorkOrders}
                salesOrders={salesOrders}
                kpis={dashboardKPIs}
                summary={dashboardSummary}
                itemIndex={itemIndex}
            />
        );
    }

    // Same outer frame as Settings: the window fills the page, the pane scrolls.
    return (
        <ShellWindow fill="page">
            <Tabs
                tabs={[
                    { key: 'overview', label: t('dashboard_overview'), icon: 'bi-speedometer2' },
                    { key: 'floor', label: t('dashboard_floor'), icon: 'bi-building' },
                ]}
                activeKey={view}
                onChange={k => setView(k as 'overview' | 'floor')}
            />
            <div style={scrollAreaStyle}>
            {view === 'floor' ? <FloorView /> : (
                <DashboardView
                    items={items}
                    workOrders={dashboardWorkOrders}
                    kpis={dashboardKPIs}
                    summary={dashboardSummary}
                    itemIndex={itemIndex}
                    kpiHistory={dashboardKpiHistory}
                    outlook={dashboardOutlook}
                    loading={loading.dashboardWorkOrders || loading.dashboard}
                />
            )}
            </div>
        </ShellWindow>
    );
}
