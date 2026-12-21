import { type PGlite, PGlite as Postgres, protocol } from '@electric-sql/pglite';

import { LONGEST_ANSWER, LONGEST_PART, LONGEST_VALUE, MOST_ROWS } from './copy-limits.js';
import type { DatabaseFiles } from './files.js';
import { OWNER_ROLE } from './pglite-pool.js';

/*
 * A copy of the store in a worker of its own, where a visitor's queries run. The page can end the
 * worker at any moment, which is the only thing that stops a running statement here, since
 * Postgres's own time limits never fire in a browser.
 *
 * The page is handed plain text and numbers and nothing else. Long values and errors are cut here,
 * and so is an answer with too many rows or too much in it. A column's name comes whole.
 */

/** What the page asks of the copy, one at a time. */
export type Ask =
    | { readonly ask: 'open'; readonly archive: Blob; readonly files: DatabaseFiles | undefined }
    /** Readies the session for one statement, as the role and the store the page chose. */
    | { readonly ask: 'ready'; readonly role: string; readonly merchantId: string }
    | { readonly ask: 'run'; readonly text: string };

/** Text that may have been cut. */
export interface Text {
    readonly text: string;
    readonly cut: boolean;
}

export interface Column {
    readonly name: string;
    readonly number: boolean;
}

/** What came back for a statement Postgres ran. */
export interface Answered {
    readonly kind: 'answered';
    readonly ms: number;
    /** The columns, where the statement gives rows at all. */
    readonly columns?: readonly Column[];
    /** The rows kept, each value in its column's place, a null as null. */
    readonly rows: readonly (readonly (Text | null)[])[];
    /** How many rows came back, one past the most where there were more. */
    readonly found: number;
    /** How many rows the statement wrote, where it is one that writes. */
    readonly changed?: number;
    /** Whether the whole answer was too long to keep. */
    readonly cut: boolean;
    /** Whether the statement left a transaction open, which was then rolled back. */
    readonly leftOpen: boolean;
}

/** Postgres's error, by the fields psql prints. */
export interface Refused {
    readonly kind: 'refused';
    readonly ms: number;
    readonly code: string;
    readonly message: Text;
    readonly detail?: Text;
    readonly hint?: Text;
    readonly where?: Text;
    readonly leftOpen: boolean;
}

/** What the copy answers. A failure of its own carries no words, since the page has its own. */
export type Reply =
    | { readonly kind: 'opened' }
    | { readonly kind: 'readied' }
    | { readonly kind: 'failed' }
    | Answered
    | Refused;

/** The types drawn as numbers: the integers, the floats, numeric, money and an object's number. */
const NUMBERS = new Set([20, 21, 23, 26, 700, 701, 790, 1700]);

/** Text cut to a length, never through the middle of a character. */
const cutTo = (text: string, longest: number): Text =>
    text.length <= longest
        ? { text, cut: false }
        : { text: text.slice(0, longest).replace(/[\uD800-\uDBFF]$/, ''), cut: true };

/** A message from Postgres, by the names PGlite gives its parts. */
interface Message {
    readonly name: string;
    /** A row's values as text. */
    readonly fields?: unknown;
    /** The command as it completed, such as "INSERT 0 1". */
    readonly text?: string;
    /** I for no transaction, and T or E for one left open. */
    readonly status?: string;
}

/** The rows as the page is given them, cut where the whole grows too long. */
const kept = (columns: readonly Column[], fields: readonly (readonly (string | null)[])[]) => {
    let room = LONGEST_ANSWER - columns.reduce((sum, { name }) => sum + name.length, 0);
    const rows: (Text | null)[][] = [];
    for (const values of fields.slice(0, MOST_ROWS)) {
        if (room < 0) break;
        rows.push(
            values.map((value) => {
                const text = value === null ? null : cutTo(value, LONGEST_VALUE);
                // An empty value still costs the page a cell.
                room -= 1 + (text?.text.length ?? 0);
                return room < 0 ? { text: '', cut: true } : text;
            })
        );
    }
    return { rows, cut: room < 0 };
};

/** The count in a completed command, where it is one that writes rows. */
const changedBy = (command = '') => {
    const count = /^(?:INSERT \d+|UPDATE|DELETE|MERGE) (\d+)$/.exec(command)?.[1];
    return count === undefined ? undefined : Number(count);
};

const answerFrom = (messages: readonly Message[]) => {
    const described = messages.find(({ name }) => name === 'rowDescription')?.fields as
        readonly { readonly name: string; readonly dataTypeID: number }[] | undefined;
    const columns = described?.map(({ name, dataTypeID }) => ({
        name,
        number: NUMBERS.has(dataTypeID),
    }));
    const fields = messages
        .filter(({ name }) => name === 'dataRow')
        .map((message) => message.fields as readonly (string | null)[]);
    const changed = changedBy(messages.find(({ name }) => name === 'commandComplete')?.text);
    return {
        ...(columns && { columns }),
        ...(changed !== undefined && { changed }),
        ...kept(columns ?? [], fields),
        found: fields.length,
    };
};

/** Postgres's error, or undefined for anything else thrown, which means the database is gone. */
const refusalFrom = (error: unknown) => {
    if (typeof error !== 'object' || error === null) return undefined;
    const said = error as Readonly<Record<string, unknown>>;
    if (typeof said.code !== 'string' || typeof said.message !== 'string') return undefined;
    const parts: { detail?: Text; hint?: Text; where?: Text } = {};
    for (const name of ['detail', 'hint', 'where'] as const) {
        const part = said[name];
        if (typeof part === 'string' && part !== '') parts[name] = cutTo(part, LONGEST_PART);
    }
    return { code: said.code, message: cutTo(said.message, LONGEST_PART), ...parts };
};

/** How Postgres ends a statement it ran: to its end, at the row limit, or with nothing to run. */
const ENDS = ['commandComplete', 'portalSuspended', 'emptyQuery'];

/**
 * Whether Postgres took the statement, said what it gives, ran it and was ready for another. A
 * database that broke, or whose messages can no longer be read, can go quiet without an error,
 * which must never pass for an answer with no rows.
 */
const finished = (messages: readonly Message[]) => {
    const names = new Set(messages.map(({ name }) => name));
    return (
        names.has('parseComplete') &&
        (names.has('rowDescription') || names.has('noData')) &&
        names.has('readyForQuery') &&
        ENDS.some((name) => names.has(name))
    );
};

/**
 * Runs one typed statement alone, through the extended protocol, which takes no more than one,
 * gives each value as the text Postgres writes and stops at the rows asked for. The sync at the end
 * commits it, so an error a commit raises is the statement's own.
 */
const run = async (db: PGlite, text: string): Promise<Answered | Refused> => {
    const { serialize } = protocol;
    const messages: Message[] = [];
    let thrown: { readonly error: unknown } | undefined;
    const send = async (message: Uint8Array) => {
        messages.push(...(await db.execProtocol(message)).messages);
    };
    const started = performance.now();
    try {
        await send(serialize.parse({ text }));
        await send(serialize.bind({}));
        await send(serialize.describe({ type: 'P' }));
        await send(serialize.execute({ rows: MOST_ROWS + 1 }));
    } catch (error) {
        thrown = { error };
    }
    try {
        await send(serialize.sync());
    } catch (error) {
        thrown ??= { error };
    }
    const ms = performance.now() - started;
    const leftOpen = db.isInTransaction();
    if (leftOpen) await db.exec('rollback');
    if (!thrown && !finished(messages)) throw new Error('the database stopped answering');
    if (!thrown) return { kind: 'answered', ms, ...answerFrom(messages), leftOpen };
    const refusal = refusalFrom(thrown.error);
    if (!refusal) throw thrown.error;
    return { kind: 'refused', ms, ...refusal, leftOpen };
};

let copy: PGlite | undefined;

const answer = async (asked: Ask): Promise<Reply> => {
    if (asked.ask === 'open') {
        copy = await Postgres.create({ ...asked.files, loadDataDir: asked.archive });
        return { kind: 'opened' };
    }
    if (!copy) throw new Error('the copy is not open');
    if (asked.ask === 'run') return run(copy, asked.text);
    // One at a time, since a rollback inside a longer string would take the rest with it. The session's
    // user is named, since once a statement has changed it, asking PGlite for the default gives the
    // changed one back.
    for (const statement of [
        'rollback',
        `set session authorization ${OWNER_ROLE}`,
        `set role ${asked.role}`,
        `set app.merchant_id = '${asked.merchantId}'`,
    ]) {
        await copy.exec(statement);
    }
    return { kind: 'readied' };
};

self.onmessage = ({ data }: MessageEvent<Ask>) => {
    void answer(data)
        .catch((): Reply => ({ kind: 'failed' }))
        .then((reply) => {
            self.postMessage(reply);
        });
};
