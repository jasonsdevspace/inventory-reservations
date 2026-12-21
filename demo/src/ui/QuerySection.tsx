import { Callout, useStatus } from '@jasonsdevspace/design-kit/react';
import { useEffect, useState } from 'react';

import type { DemoDatabase } from '../db/boot.js';
import type { QueryPanel } from './QueryPanel.js';

const LOST =
    'This panel could not load. Check your connection, then reload the page. Reloading clears the orders you placed.';

export interface QueryPanelProps {
    readonly demo: DemoDatabase;
    readonly merchantId: string;
    /** How many times the store's data has changed since the page opened. */
    readonly changes: number;
}

/**
 * "Write your own query", closed. What it opens to is loaded when a visitor opens it, so no one
 * else pays for it. It is loaded by hand rather than by React's lazy, which would throw a failed
 * load at the whole page and never try again.
 */
export const QuerySection = (props: QueryPanelProps) => {
    const say = useStatus();
    // A link to the panel lands on it open, as a link to "Try to break it" does.
    const [open, setOpen] = useState(() => window.location.hash === '#query');
    const [loaded, setLoaded] = useState<{ readonly Panel: typeof QueryPanel } | 'lost'>();
    const wanted = open && typeof loaded !== 'object';

    useEffect(() => {
        if (!wanted) return undefined;
        let left = false;
        import('./QueryPanel.js').then(
            ({ QueryPanel: Panel }) => {
                if (!left) setLoaded({ Panel });
            },
            () => {
                if (left) return;
                setLoaded('lost');
                say(LOST);
            }
        );
        return () => {
            left = true;
        };
    }, [wanted, say]);

    return (
        <section className="dk-panel" id="query" tabIndex={-1} aria-labelledby="query-title">
            <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
                <summary>
                    <h2 className="dk-panel-title" id="query-title">
                        Write your own query
                    </h2>
                </summary>
                {loaded === undefined && (
                    <div className="dk-waiting">
                        <p className="dk-loading">Loading this panel.</p>
                    </div>
                )}
                {loaded === 'lost' && <Callout tone="danger">{LOST}</Callout>}
                {typeof loaded === 'object' && <loaded.Panel {...props} />}
            </details>
        </section>
    );
};
