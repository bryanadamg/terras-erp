'use client';

import StockOnHandView from '../components/stock/StockOnHandView';
import MobileStockView from '../components/mobile/StockView';
import { useEffect, useState } from 'react';
import { useData } from '../context/DataContext';
import { useItemSearch } from '../components/shared/useEntitySearch';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import { API_BASE } from '../components/shared/apiBase';

export default function StockPage() {
    // No `stockBalance` in the desktop grid on purpose: it's server-paginated
    // against /stock/balance/paginated. DataContext's `stockBalance` holds only the
    // items a screen asked for (ensureStock) — here, the mobile browse page.
    const { items, locations, attributes, categories, stockBalance, ensureStock, fetchData, authFetch, loading } = useData();
    const isMobile = useIsMobile();

    // Item picker source for the New Entry modal — server typeahead, so it reaches
    // past the 50-row page DataContext holds.
    const { results: selectItems, onSearch: handleItemSearch } = useItemSearch({ seed: items });

    // The phone's tab bar doesn't prefetch the way the sidebar does, so arriving
    // from a page that never read items has to ask here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(() => { if (isMobile && loading.items) fetchData('stock'); }, [isMobile]);

    // The mobile browse list shows stock for the items on its page only. Ready once
    // the first ask has settled: `loading.stockBalance` is still false in the render
    // between the items landing and that ask going out.
    const [stockReady, setStockReady] = useState(false);
    useEffect(() => {
        if (isMobile && !loading.items) ensureStock(items.map((i: any) => i.id)).then(() => setStockReady(true));
    }, [isMobile, items, loading.items, ensureStock]);

    if (isMobile) {
        return <MobileStockView items={items} locations={locations} stockBalance={stockBalance} loading={!stockReady} />;
    }

    return (
        <StockOnHandView
            locations={locations}
            attributes={attributes}
            categories={categories}
            items={selectItems}
            onSearchItems={handleItemSearch}
            onRefresh={fetchData}
            authFetch={authFetch}
            apiBase={API_BASE}
        />
    );
}
