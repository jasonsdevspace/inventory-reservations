import { LONGEST_RUN_MS } from './copy-limits.js';
import type { Answered, Ask, Refused, Reply } from './copy-worker.js';
import workerUrl from './copy-worker.js?worker&url';
import type { DatabaseFiles } from './files.js';

/*
 * The page's side of the copy a visitor's queries run in. The page keeps the clock, and ending the
 * worker is the only way to stop a statement, so a stop and a reset both lose the copy, and the next
 * query takes a new one.
 */

/** The part of a worker the client uses, which a test can stand in for. */
export interface CopyWorker {
    postMessage: (ask: Ask) => void;
    terminate: () => void;
    onmessage: ((event: { readonly data: Reply }) => void) | null;
    onerror: ((event: never) => void) | null;
}

/** Why a copy ended: its time, a press of the visitor's, or a failure of its own. */
export type Ending = 'time' | 'visitor' | 'failed';

/** What became of a statement. One the copy ended under has no answer. */
export type Ran =
    Answered | Refused | { readonly kind: 'ended'; readonly by: Ending; readonly ms: number };

/**
 * Starts the worker from a one-line module at a blob: address, which imports the built file. A
 * worker started from the file's own address would take no policy, since the page's is in its markup,
 * and one started from a blob: takes the page's.
 */
const startWorker = (): CopyWorker => {
    const file = new URL(workerUrl, window.location.href).href;
    const module = new Blob([`import ${JSON.stringify(file)};`], { type: 'text/javascript' });
    const address = URL.createObjectURL(module);
    const worker = new Worker(address, { type: 'module' });
    // The address is read as the worker starts, which is over by its first message.
    worker.addEventListener('message', () => URL.revokeObjectURL(address), { once: true });
    return worker as CopyWorker;
};

/** One worker, from its start to its end. */
interface Session {
    worker?: CopyWorker;
    hear?: (reply: Reply) => void;
    readonly over: Promise<Ending>;
    readonly finish: (by: Ending) => void;
}

const newSession = (): Session => {
    let finish: Session['finish'] = () => undefined;
    const over = new Promise<Ending>((resolve) => {
        finish = resolve;
    });
    return { over, finish };
};

export interface CopyOptions {
    /** Takes the store as it stands. */
    readonly archive: () => Promise<Blob>;
    readonly files: DatabaseFiles | undefined;
    readonly start?: () => CopyWorker;
}

export const createCopy = ({ archive, files, start = startWorker }: CopyOptions) => {
    let state: 'none' | 'starting' | 'ready' | 'running' = 'none';
    let current: Session | undefined;

    const end = (by: Ending) => {
        const ended = current;
        current = undefined;
        state = 'none';
        ended?.worker?.terminate();
        ended?.finish(by);
    };

    /** Asks the session's worker, and gives its reply, or why it ended before it had one. */
    const asked = async (session: Session, ask: Ask): Promise<Reply | Ending> => {
        const reply = new Promise<Reply>((resolve) => {
            session.hear = resolve;
        });
        session.worker?.postMessage(ask);
        const heard = await Promise.race([reply, session.over]);
        // A database that failed once is in no known state, so its worker goes with it.
        if (typeof heard === 'object' && heard.kind === 'failed') {
            end('failed');
            return 'failed';
        }
        return heard;
    };

    /** Starts a worker on the store as it stands, and says why where it ended first. */
    const open = async (session: Session): Promise<Ending | undefined> => {
        const taken = await Promise.race([archive().catch((): Ending => 'failed'), session.over]);
        if (typeof taken === 'string') return taken;
        const worker = start();
        session.worker = worker;
        // Messages already on their way when a worker is ended can still arrive.
        worker.onmessage = ({ data }) => {
            if (current === session) session.hear?.(data);
        };
        worker.onerror = () => {
            if (current === session) end('failed');
        };
        const opened = await asked(session, { ask: 'open', archive: taken, files });
        return typeof opened === 'string' ? opened : undefined;
    };

    return {
        /** Where the copy is. A stop and a reset both return it to none. */
        state: () => state,

        /**
         * Readies the copy for one statement as the role and the store given, starting it first
         * where there is none. It gives why it could not, where it could not.
         */
        ready: async (role: string, merchantId: string): Promise<Ending | undefined> => {
            const session = current ?? newSession();
            const isNew = current === undefined;
            current = session;
            state = 'starting';
            try {
                const lost = isNew ? await open(session) : undefined;
                const readied = lost ?? (await asked(session, { ask: 'ready', role, merchantId }));
                if (typeof readied === 'string') {
                    if (current === session) end(readied);
                    return readied;
                }
            } catch {
                // A browser that will not start the worker says so by throwing.
                if (current === session) end('failed');
                return 'failed';
            }
            state = 'ready';
            return undefined;
        },

        /** Runs one statement in a copy that is ready for it, and ends the copy at its time. */
        run: async (text: string): Promise<Ran> => {
            const session = current;
            if (!session || state !== 'ready') throw new Error('the copy is not ready');
            state = 'running';
            const started = performance.now();
            const clock = setTimeout(() => end('time'), LONGEST_RUN_MS);
            const heard = await asked(session, { ask: 'run', text });
            clearTimeout(clock);
            if (typeof heard === 'string') {
                return { kind: 'ended', by: heard, ms: performance.now() - started };
            }
            state = 'ready';
            return heard as Answered | Refused;
        },

        /** Ends the copy, even in the middle of a statement. The next one is taken afresh. */
        end: () => end('visitor'),
    };
};

export type Copy = ReturnType<typeof createCopy>;
