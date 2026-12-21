import { Callout, SkipLink, StatusProvider, useKeptFocus } from '@jasonsdevspace/design-kit/react';
import { useEffect, useRef, useState } from 'react';

import { bootDemoDatabase, type DemoDatabase } from '../db/boot.js';
import { downloadDatabaseFiles } from '../db/files.js';
import { createQueryLog } from '../db/query-log.js';
import { Benchmark } from './Benchmark.js';
import { Demo } from './Demo.js';
import { ABOUT_URL, BENCHMARK_URL, DECISIONS_URL, Footer, Strip } from './Portfolio.js';
import { Race } from './Race.js';

type Boot =
    | { readonly state: 'starting' }
    | { readonly state: 'ready'; readonly demo: DemoDatabase }
    | { readonly state: 'failed'; readonly message: string };

/**
 * Started once per page load and never torn down, so React's development
 * double render does not boot a second database.
 */
let booting: Promise<DemoDatabase> | undefined;

/** What the page sends its database, kept apart from it so the log outlives any one database. */
const queryLog = createQueryLog();

/** How long a landed section is held in view while panels above it settle. */
const SETTLE_MS = 3000;

/**
 * A link from the explainer names a section. The browser scrolls to it on
 * arrival when it is there, and does nothing when it only renders once
 * Postgres is up. The live store's loading card carries the store's id and
 * stands where the store is drawn, so a link to the store is scrolled to the
 * card at once, without focus, and counts as missing until the store is
 * there. So a section that was missing or still loading on arrival is
 * scrolled to and focused when it appears, and held there while the panels
 * above it finish arriving, unless the reader has turned the wheel, touched,
 * pressed or clicked since, in which case the page is theirs and stays where
 * they put it. A scroll alone is not counted, since the page's own scrolls
 * and the browser's jump to the address fire it too.
 */
const useLandOnSection = (ready: boolean) => {
    const pending = useRef(false);
    const taken = useRef(false);
    useEffect(() => {
        const id = window.location.hash.slice(1);
        if (!id) return undefined;
        const present = document.getElementById(id);
        const drawn = ':not([data-loading], [data-loading] *)';
        pending.current = !present?.matches(drawn);
        if (present && pending.current) present.scrollIntoView();
        const takeOver = () => {
            taken.current = true;
        };
        const signals = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
        for (const signal of signals) {
            window.addEventListener(signal, takeOver, { passive: true, once: true });
        }
        return () => {
            for (const signal of signals) window.removeEventListener(signal, takeOver);
        };
    }, []);
    useEffect(() => {
        if (!ready || !pending.current || taken.current) return undefined;
        const target = document.getElementById(window.location.hash.slice(1));
        if (!target) return undefined;
        pending.current = false;
        target.scrollIntoView();
        target.focus({ preventScroll: true });
        // A panel above may still be on its way. Until it has settled, each change
        // in the page's height puts the section back in view.
        const hold = new ResizeObserver(() => {
            if (!taken.current) target.scrollIntoView();
        });
        hold.observe(document.body);
        const release = window.setTimeout(() => hold.disconnect(), SETTLE_MS);
        return () => {
            hold.disconnect();
            window.clearTimeout(release);
        };
    }, [ready]);
};

/**
 * The page. The race and the benchmark need no database, so they render at
 * once, and only the live service waits for Postgres to start.
 */
export const App = () => {
    const [boot, setBoot] = useState<Boot>({ state: 'starting' });
    useLandOnSection(boot.state === 'ready');
    // The loading card's link goes as the store is drawn or the start fails. Focus on it moves to
    // the section with the store's id, the store or the card itself, rather than the page's body,
    // and without scrolling, since the visitor did not ask to move.
    const loadingCard = useKeptFocus<HTMLElement>('live', { preventScroll: true });

    useEffect(() => {
        booting ??= downloadDatabaseFiles().then((start) => bootDemoDatabase(start, queryLog));
        booting.then(
            (demo) => setBoot({ state: 'ready', demo }),
            (error: unknown) =>
                setBoot({
                    state: 'failed',
                    // PGlite can stop with an object of its own that holds no words.
                    message:
                        error instanceof Error
                            ? error.message
                            : 'it stopped while starting. Reload the page to try again',
                })
        );
    }, []);

    return (
        <>
            <SkipLink />
            <Strip />
            <main id="main-content" tabIndex={-1} className="dk-page">
                <p className="dk-eyebrow dk-eyebrow-as-written">inventory-reservations</p>
                <h1>
                    Two shoppers want the last item. <br />
                    Exactly one gets it.
                </h1>
                <p className="dk-lead">
                    When two shoppers buy the last item at the same moment, a store can sell it
                    twice. The demo starts without protection, so you can watch that happen. Choose
                    "With protection", and exactly one shopper gets the item while the other is told
                    it is gone. Try it, then place orders of your own and try to break the rules,
                    with a real database that runs in this page. There is nothing to install.
                </p>
                <p>
                    <a className="dk-button" href={ABOUT_URL}>
                        How it works
                    </a>
                </p>

                <Race />

                {boot.state === 'ready' ? (
                    <StatusProvider>
                        <Demo demo={boot.demo} />
                    </StatusProvider>
                ) : (
                    <section
                        ref={loadingCard}
                        className="dk-panel"
                        id="live"
                        tabIndex={-1}
                        aria-labelledby="live-title"
                        data-loading={boot.state === 'starting' ? '' : undefined}
                    >
                        <h2 className="dk-panel-title" id="live-title">
                            Try it yourself
                        </h2>
                        {boot.state === 'starting' ? (
                            <p className="dk-note">
                                Starting the demo's database in your browser. The first visit
                                downloads about 5&nbsp;MB. While it starts,{' '}
                                <a href={ABOUT_URL}>read how it works</a>.
                            </p>
                        ) : null}
                        <Callout tone="danger" live="alert">
                            {boot.state === 'failed'
                                ? `Postgres, the demo's database, could not start: ${boot.message}. "Two shoppers, one item" and "What each protection costs" still work.`
                                : null}
                        </Callout>
                    </section>
                )}

                <p className="dk-muted">
                    For engineers: the <a href={DECISIONS_URL}>decision records</a> and the{' '}
                    <a href={BENCHMARK_URL}>benchmark results</a>.
                </p>
                <Benchmark />
            </main>
            <Footer />
        </>
    );
};
