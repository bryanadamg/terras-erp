'use client';

import FlowView from '../components/dashboard/FlowView';
import MobileDashboardView from '../components/mobile/DashboardView';
import { useEffect } from 'react';
import { useData } from '../context/DataContext';
import { useUser } from '../context/UserContext';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import UIWindow from '@bryanadamg/terras-ui/components/Window';
import { ShellWindow } from '../components/shared/shellTheme';

export default function DashboardPage() {
    const {
        items, stockBalance, dashboardWorkOrders, salesOrders, dashboardKPIs,
        dashboardSummary, itemIndex, fetchData,
    } = useData();
    const { currentUser } = useUser();
    const isMobile = useIsMobile();

    // Login sets currentUser while the URL is still /login, so DataContext's
    // first fetch targets 'login' and skips every dashboard payload; the
    // router.push that follows fetches nothing. Ask for it here. fetchData
    // dedupes in-flight targets, so a sidebar click or cold start that already
    // asked costs no second round-trip. Only the phone view reads these now; the
    // desktop flow canvas fetches its own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (currentUser && isMobile) fetchData('dashboard'); }, [currentUser, isMobile]);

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
    // Window.Body, not a bare scroll div: a transparent pane lets the frame's
    // beige --terras-win-bg show through instead of the light window body.
    return (
        <ShellWindow fill="page">
            <UIWindow.Body><FlowView /></UIWindow.Body>
        </ShellWindow>
    );
}
