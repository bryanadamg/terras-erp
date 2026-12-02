'use client';

// Parks native `title`s app-wide and echoes clipped text in the styled bubble —
// extracted into terras-ui's Tooltip module from this file, unchanged. A default
// export kept for layout.tsx, a server component importing across the client
// boundary (hence import-then-export rather than a re-export).
import { useEffect, useState } from 'react';
import { GlobalTooltip as TerrasGlobalTooltip } from '@bryanadamg/terras-ui/components/Tooltip';

// Parking rewrites `title` (and may add `aria-label`), so it must not touch server
// HTML React hasn't hydrated yet — page segments hydrate after this root-layout
// component, and a rewritten attribute there is a hydration mismatch. React tags
// every node it owns with a `__reactFiber$…` key; untagged = not hydrated yet.
const isHydrated = (el: Element) => Object.keys(el).some((k) => k.startsWith('__reactFiber$'));
// ponytail: titles set by non-React code never get the tag (and a slow asset can hold
// readyState), so stop waiting after this.
const MAX_WAIT_MS = 5000;

// The tag alone isn't enough: React sets it when it *starts* hydrating a node, and
// that pass can still be thrown away and redone (it re-reads the DOM then). React's
// scheduler keeps posting tasks while hydration work remains, so an idle callback
// only fires once it has really finished.
const whenIdle = (fn: () => void) =>
    typeof window.requestIdleCallback === 'function'
        ? window.requestIdleCallback(fn, { timeout: 1000 })
        : window.setTimeout(fn, 200); // Safari: no requestIdleCallback

export default function GlobalTooltip() {
    const [ready, setReady] = useState(false);
    useEffect(() => {
        const deadline = Date.now() + MAX_WAIT_MS;
        let timer: number | undefined;
        let cancelled = false;
        // readyState first: until the stream ends, page HTML can still arrive, and
        // the tooltip's observer would park it the moment it lands, pre-hydration.
        const pending = () => document.readyState !== 'complete'
            || Array.from(document.querySelectorAll('[title]')).some((el) => !isHydrated(el));
        const check = () => {
            if (cancelled) return;
            if (Date.now() > deadline) setReady(true);
            else if (pending()) timer = window.setTimeout(check, 50);
            else whenIdle(() => { if (cancelled) return; if (pending()) check(); else setReady(true); });
        };
        check();
        return () => { cancelled = true; window.clearTimeout(timer); };
    }, []);
    return ready ? <TerrasGlobalTooltip /> : null;
}
