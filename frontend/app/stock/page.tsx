'use client';

import StockOnHandView from '../components/stock/StockOnHandView';
import MobileStockView from '../components/mobile/StockView';
import { useEffect } from 'react';
import { useData } from '../context/DataContext';
import { useItemSearch } from '../components/shared/useEntitySearch';
import { useIsMobile } from '@bryanadamg/terras-ui/components/MobileShell';
import { API_BASE } from '../components/shared/apiBase';

export default function StockPage() {
    // No `stockBalance` in the desktop grid on purpose: it's server-paginated
    // against /stock/balance/paginated. DataContext's `stockBalance` holds only the
    // items a screen asked for (ensureStock) — here, the mobile browse page.
    const { items, locations, attributes, categories, stockBalance, ensureStock, fetchData, authFetch } = useData();
    const isMobile = useIsMobile();

    // Item picker source for the New Entry modal — server typeahead, so it reaches
    // past the 50-row page DataContext holds.
    const { results: selectItems, onSearch: handleItemSearch } = useItemSearch({ seed: items });

    // The mobile browse list shows stock for the items on its page only.
    useEffect(() => { if (isMobile) ensureStock(items.map((i: any) => i.id)); }, [isMobile, items, ensureStock]);

    if (isMobile) {
        return <MobileStockView items={items} locations={locations} stockBalance={stockBalance} />;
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
