import { Callout, SkipLink } from '@jasonsdevspace/design-kit/react';
import { useEffect, useRef, useState } from 'react';

import { bootDemoDatabase, type DemoDatabase } from '../db/boot.js';
import { downloadDatabaseFiles } from '../db/files.js';
import { Benchmark } from './Benchmark.js';
import { Demo } from './Demo.js';
import { ABOUT_URL, Footer, REPO_URL, Strip } from './Portfolio.js';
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

/** How long a landed section is held in view while panels above it settle. */
const SETTLE_MS = 3000;

/**
 * A link from the explainer names a section. The browser scrolls to it on
 * arrival when it is there, and does nothing when it only renders once
 * Postgres is up. So a section that was missing on arrival is scrolled to
 * and focused when it appears, and held there while the panels above it
 * finish arriving, unless the reader has scrolled, pressed or clicked
 * since, in which case the page is theirs and stays where they put it.
 */
const useLandOnSection = (ready: boolean) => {
    const pending = useRef(false);
    const taken = useRef(false);
    useEffect(() => {
        const id = window.location.hash.slice(1);
        if (!id) return undefined;
        pending.current = document.getElementById(id) === null;
        const takeOver = () => {
            taken.current = true;
        };
        const signals = ['scroll', 'wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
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

    useEffect(() => {
        booting ??= downloadDatabaseFiles().then(bootDemoDatabase);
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
                <h1>inventory-reservations</h1>
                <p className="dk-lead">
                    An inventory ledger that keeps two customers from buying the last unit. Stock is
                    an append-only history rather than a number that gets changed, and the moment
                    two orders arrive together is handled by the database, not by hope.
                </p>
                <ul className="dk-pills" role="list">
                    <li>
                        <a className="dk-pill" href={`${REPO_URL}/tree/main/docs/decisions`}>
                            Decision records
                        </a>
                    </li>
                    <li>
                        <a
                            className="dk-pill"
                            href={`${REPO_URL}/blob/main/docs/benchmarks/results.md`}
                        >
                            Benchmark
                        </a>
                    </li>
                </ul>

                <Race />

                {boot.state === 'ready' ? (
                    <Demo demo={boot.demo} />
                ) : (
                    <section className="dk-panel" id="live" tabIndex={-1}>
                        <h2 className="dk-panel-title">Run the service</h2>
                        {boot.state === 'starting' ? (
                            <p className="dk-note">
                                Starting Postgres in your browser and applying the service's schema.
                                This downloads about 5 MB the first time. While it starts,{' '}
                                <a href={ABOUT_URL}>read how it works</a>.
                            </p>
                        ) : null}
                        <Callout tone="danger" live="alert">
                            {boot.state === 'failed'
                                ? `Postgres, the demo's database, could not start: ${boot.message}. "Two buyers, one unit" and "What each protection costs" still work.`
                                : null}
                        </Callout>
                    </section>
                )}

                <Benchmark />
            </main>
            <Footer />
        </>
    );
};
