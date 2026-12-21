import type { Sent, Watch } from './pglite-pool.js';

/*
 * What the page sent its database, kept outside React and outside the database, so it lasts as
 * long as the page does whichever database answers.
 *
 * A press and a read the page makes to redraw itself are kept apart, since a reread runs once a
 * second while a cart's minute runs down and would push every press out within the minute.
 */

/** The most presses kept, the newest first. */
export const PRESSES_KEPT = 20;

/** A statement as the log keeps it, with the row itself only where exactly one came back. */
export interface LoggedStatement extends Omit<Sent, 'rows'> {
    /** How many rows came back. */
    readonly count?: number;
    readonly row?: unknown;
}

/** One press, with every statement it sent in the order they went. */
export interface LoggedPress {
    /** Which press it was, counted from the page's first. */
    readonly number: number;
    readonly title: string;
    /** The sentence the page gave the visitor. */
    readonly answer: string;
    /** What the press failed with, where the page could not answer it. */
    readonly thrown?: { readonly error: unknown };
    readonly statements: readonly LoggedStatement[];
}

/** What a press is listed under, and the sentence the page gives for each way it can end. */
export interface PressWords<T> {
    readonly title: string;
    readonly answer: (result: T) => string;
    readonly failed: string;
}

/** The presses kept, newest first, and how many older ones were dropped. */
export interface Presses {
    readonly kept: readonly LoggedPress[];
    readonly dropped: number;
}

/** The page's own reads: how many it has made, and what the latest one sent. */
export interface OwnReads {
    readonly times: number;
    readonly latest: readonly LoggedStatement[];
}

/** A statement without its rows, which a long history would fill the page's memory with. */
const withoutRows = ({ rows, ...rest }: Sent): LoggedStatement => ({
    ...rest,
    ...(rows && { count: rows.length }),
    ...(rows?.length === 1 && { row: rows[0] }),
});

export const createQueryLog = () => {
    let presses: Presses = { kept: [], dropped: 0 };
    let started = 0;
    let finished = 0;
    let reads: OwnReads = { times: 0, latest: [] };
    const listeners = new Set<() => void>();

    const keep = (press: LoggedPress) => {
        const kept = [press, ...presses.kept.filter(({ number }) => number !== press.number)]
            .sort((a, b) => b.number - a.number)
            .slice(0, PRESSES_KEPT);
        presses = { kept, dropped: finished - kept.length };
        for (const listener of listeners) listener();
    };

    /**
     * Runs the work with a watcher of its own, and hands over what it sent once it has ended,
     * failed or not. A connection given up as untrustworthy is rolled back after the work has
     * failed, so a statement that arrives late is handed over too.
     */
    const collect = async <T>(
        work: (watch: Watch) => Promise<T>,
        ended: () => void,
        hand: (statements: readonly LoggedStatement[]) => void
    ): Promise<T> => {
        const statements: LoggedStatement[] = [];
        let over = false;
        try {
            return await work((sent) => {
                statements.push(withoutRows(sent));
                if (over) hand([...statements]);
            });
        } finally {
            over = true;
            ended();
            hand([...statements]);
        }
    };

    return {
        /** Runs what a press asks for, and keeps every statement its watcher is told of. */
        press: <T>(
            { title, answer, failed }: PressWords<T>,
            work: (watch: Watch) => Promise<T>
        ): Promise<T> => {
            const number = ++started;
            let ending: Pick<LoggedPress, 'answer' | 'thrown'> = { answer: failed };
            return collect(
                async (watch) => {
                    try {
                        const result = await work(watch);
                        ending = { answer: answer(result) };
                        return result;
                    } catch (error) {
                        ending = { answer: failed, thrown: { error } };
                        throw error;
                    }
                },
                () => {
                    finished += 1;
                },
                (statements) => keep({ number, title, ...ending, statements })
            );
        },

        /** Runs a read the page makes to redraw itself, and keeps the latest one's statements. */
        read: <T>(work: (watch: Watch) => Promise<T>): Promise<T> => {
            let time = 0;
            return collect(
                work,
                () => {
                    time = reads.times + 1;
                    reads = { times: time, latest: [] };
                },
                (latest) => {
                    if (reads.times === time) reads = { times: time, latest };
                }
            );
        },

        /** The presses as they stand, the same object until one is added or a late statement joins one. */
        presses: () => presses,

        /** The page's own reads as they stand. Nothing is told when one is added. */
        ownReads: () => reads,

        /** Calls back as a press is added or a late statement joins one, and returns how to stop. */
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
};

export type QueryLog = ReturnType<typeof createQueryLog>;
