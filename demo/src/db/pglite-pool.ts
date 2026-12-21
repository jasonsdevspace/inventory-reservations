import type { PGlite } from '@electric-sql/pglite';

import type {
    Connection,
    ConnectionPool,
    QueryResult,
} from '../../../src/postgres/pool/connection.js';

/**
 * PGlite, presented to the store as a connection pool.
 *
 * PGlite is one Postgres session, not a server, so there is only ever one
 * connection to hand out. Callers queue for it, which makes this a pool of
 * size one. The store is written against exactly this interface, so it runs
 * here unchanged, transactions, locks and retries included.
 *
 * Every pool on the same database shares the session, so the queue belongs
 * to the database rather than to a pool. A pool with a role switches to it
 * for the length of each connection, which is what puts the store under the
 * same row level security and the same missing privileges as the service.
 */

type Release = () => void;

/** The user PGlite starts the database as, which `reset role` goes back to. */
export const OWNER_ROLE = 'postgres';

/** One statement as it went to Postgres, with its parameters, how long it took and its answer. */
export interface Sent {
    readonly text: string;
    readonly values?: readonly unknown[] | undefined;
    /** The role the statement's connection was given. */
    readonly role: string;
    /** Whether it is the first on its connection, the choice of role each connection starts with. */
    readonly opens?: boolean;
    /** Milliseconds from sending the statement to its answer, measured once the session is free. */
    readonly ms: number;
    readonly rows?: readonly unknown[];
    /** How many rows came back, for a sender that hands over no row, as a visitor's query does. */
    readonly count?: number;
    /** Whether there were more rows than its count, past the limit a visitor's query stops at. */
    readonly more?: boolean;
    readonly affected?: number | undefined;
    readonly error?: unknown;
    /** Whether a visitor wrote it, so it is what the press was for, whatever it says. */
    readonly typed?: boolean;
}

/** Told of every statement a pool sends, the role it switches to included. */
export type Watch = (sent: Sent) => void;

const queues = new WeakMap<PGlite, Promise<void>>();

/** Waits for the session to be free, and returns how to free it again. */
const acquire = async (db: PGlite): Promise<Release> => {
    const previous = queues.get(db) ?? Promise.resolve();
    let release: Release = () => undefined;
    const next = new Promise<void>((resolve) => {
        release = resolve;
    });
    queues.set(
        db,
        previous.then(() => next)
    );
    await previous;
    return release;
};

/**
 * The database as one uncompressed archive, taken on a turn of its own, so it never falls inside an
 * order's transaction, and every order placed before it is in it.
 */
export const archiveOf = async (db: PGlite): Promise<Blob> => {
    const release = await acquire(db);
    try {
        return await db.dumpDataDir('none');
    } finally {
        release();
    }
};

/** Sends one statement, and tells the watcher what went and what came back, if there is one. */
const sent = async <T>(
    watch: Watch | undefined,
    statement: Pick<Sent, 'text' | 'values' | 'role' | 'opens'>,
    send: () => Promise<T>,
    answer: (result: T) => Pick<Sent, 'rows' | 'affected'>
): Promise<T> => {
    const started = performance.now();
    try {
        const result = await send();
        watch?.({ ...statement, ms: performance.now() - started, ...answer(result) });
        return result;
    } catch (error) {
        watch?.({ ...statement, ms: performance.now() - started, error });
        throw error;
    }
};

const run = async <R>(
    db: PGlite,
    statement: Pick<Sent, 'text' | 'role'> & { readonly values?: unknown[] | undefined },
    watch: Watch | undefined
): Promise<QueryResult<R>> => {
    const result = await sent(
        watch,
        statement,
        () => db.query<R>(statement.text, statement.values),
        (answer) => ({ rows: answer.rows, affected: answer.affectedRows })
    );
    // PGlite reports affected rows for writes and rows for reads. The store
    // reads rowCount the way pg sets it, which is the count either way.
    const affected = result.affectedRows ?? 0;
    return { rows: result.rows, rowCount: affected > 0 ? affected : result.rows.length };
};

/** Runs a statement with no parameters, such as a change of role, in front of the watcher. */
const exec = (
    db: PGlite,
    statement: Pick<Sent, 'text' | 'role' | 'opens'>,
    watch: Watch | undefined
) =>
    sent(
        watch,
        statement,
        () => db.exec(statement.text),
        () => ({})
    );

/**
 * A pool on the database, as the role given or else as the owner. A watcher, where one is given,
 * is told of every statement this pool sends, and of no other pool's.
 */
export const createPglitePool = (db: PGlite, role?: string, watch?: Watch): ConnectionPool => {
    const runsAs = role ?? OWNER_ROLE;
    const connect = async (): Promise<Connection> => {
        const release = await acquire(db);
        try {
            await exec(
                db,
                { text: role ? `set role ${role}` : 'reset role', role: runsAs, opens: true },
                watch
            );
        } catch (error) {
            release();
            throw error;
        }

        let released = false;
        return {
            query: <R>(text: string, values?: unknown[]) =>
                run<R>(db, { text, values, role: runsAs }, watch),
            release: (destroy) => {
                if (released) return;
                released = true;
                // A connection given up as untrustworthy may still be inside a
                // transaction. There is no second session to fall back on, so
                // this one is put back in a known state before anyone else
                // gets it.
                const reset = destroy
                    ? exec(db, { text: 'rollback', role: runsAs }, watch).catch(() => undefined)
                    : undefined;
                void Promise.resolve(reset).then(release);
            },
        };
    };

    return {
        connect,
        query: async <R>(text: string, values?: unknown[]) => {
            const connection = await connect();
            try {
                return await connection.query<R>(text, values);
            } finally {
                connection.release();
            }
        },
    };
};
