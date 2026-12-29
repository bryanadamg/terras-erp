'use client';
import { useEffect } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { useData } from '../../context/DataContext';
import { useRememberedTab } from '../../hooks/useRememberedTab';
import { Tabs, TabDef } from '../shared/Tabs';
import DyeRecipeTab from './DyeRecipeTab';
import DyeingOrdersTab from './DyeingOrdersTab';
import SettingOrdersTab from './SettingOrdersTab';
import { xpFont } from '../shared/xpTheme';
import { viewShellStyle } from '../shared/shellTheme';
import { useUser } from '../../context/UserContext';

// ── XP Style Constants ─────────────────────────────────────────────────────────

// ── Tab definitions ───────────────────────────────────────────────────────────
type TabKey = 'recipes' | 'dyeing' | 'setting';

// Each tab opens on its own .view code; the route opens on any of them.
const TABS: (TabDef<TabKey> & { perm: string })[] = [
    { key: 'recipes', label: 'Dye Recipes',     icon: 'bi-journal-text',     perm: 'dye_recipe.view' },
    { key: 'dyeing',  label: 'Dyeing Orders',   icon: 'bi-droplet-half',     perm: 'dye_order.view' },
    { key: 'setting', label: 'Setting Orders',  icon: 'bi-thermometer-half', perm: 'setting_order.view' },
];

export default function DyeingSettingView() {
    const { authFetch, items, attributes } = useData();
    const searchParams = useSearchParams();
    const router = useRouter();
    const { hasPermission } = useUser();
    const visibleTabs = TABS.filter(t => hasPermission(t.perm));
    const visibleKeys = visibleTabs.map(t => t.key);
    const [rememberedTab, setActiveTab] = useRememberedTab<TabKey>('dyeing-setting', visibleKeys[0] ?? 'recipes', visibleKeys);
    const activeTab = visibleKeys.includes(rememberedTab) ? rememberedTab : visibleKeys[0];

    // Deep-link from Color Library "create recipe for this color": force the recipes
    // tab and hand the color id to DyeRecipeTab, which opens its create panel on it.
    const recipeColorId = searchParams.get('recipe_color_id');
    useEffect(() => { if (recipeColorId) setActiveTab('recipes'); }, [recipeColorId]);

    // ── Render ────────────────────────────────────────────────────────────────
    return (
        <div style={viewShellStyle('page', { fontFamily: xpFont })}>
            {/* Tabs bar */}
            <Tabs tabs={visibleTabs} activeKey={activeTab} onChange={setActiveTab} />

            {/* Content area */}
            <div style={{
                flex: 1,
                background: '#fff',
                overflow: 'hidden',
                display: 'flex',
                flexDirection: 'column',
            }}>
                {activeTab === 'recipes' && (
                    <DyeRecipeTab
                        items={items}
                        attributes={attributes || []}
                        authFetch={authFetch}
                        initialColorId={recipeColorId}
                        onColorConsumed={() => router.replace('/dyeing-setting')}
                    />
                )}
                {activeTab === 'dyeing' && (
                    <DyeingOrdersTab
                        items={items}
                        authFetch={authFetch}
                    />
                )}
                {activeTab === 'setting' && (
                    <SettingOrdersTab
                        items={items}
                        authFetch={authFetch}
                    />
                )}
            </div>
        </div>
    );
}
