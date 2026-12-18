'use client';
import React from 'react';
import { field as xpInput } from '@bryanadamg/terras-ui/styles';

/** A list toolbar's From/To day boxes (YYYY-MM-DD, either may be blank), sent as
 *  `date_from`/`date_to` with the viewer's `tz` so the server counts local days. */
export default function DateRangeFilter({ from, to, onChange }: {
    from: string; to: string; onChange: (from: string, to: string) => void;
}) {
    return (
        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11 }}>
            <span>From</span>
            <input type="date" aria-label="From date" style={xpInput({ width: 122 })} value={from} onChange={e => onChange(e.target.value, to)} />
            <span>To</span>
            <input type="date" aria-label="To date" style={xpInput({ width: 122 })} value={to} onChange={e => onChange(from, e.target.value)} />
        </span>
    );
}
