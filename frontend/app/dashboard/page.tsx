'use client';

import FlowView from '../components/dashboard/FlowView';
import MobileDashboardView from '../components/mobile/DashboardView';
import { useData } from '../context/DataContext';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import UIWindow from '@bryanadamg/terras-ui/components/Window';
import { ShellWindow } from '../components/shared/shellTheme';

export default function DashboardPage() {
    const {
        items, stockBalance, dashboardWorkOrders, dashboardKPIs,
        dashboardSummary, itemIndex, loading,
    } = useData();
    const isMobile = useIsMobile();

    if (isMobile) {
        return (
            <MobileDashboardView
                items={items}
                stockBalance={stockBalance}
                workOrders={dashboardWorkOrders}
                kpis={dashboardKPIs}
                summary={dashboardSummary}
                itemIndex={itemIndex}
                loading={loading}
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
