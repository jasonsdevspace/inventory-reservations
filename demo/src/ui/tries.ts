import { APP_ROLE, type DemoDatabase } from '../db/boot.js';
import { OWNER_ROLE, type Sent, type Watch } from '../db/pglite-pool.js';

/*
 * What "Try to break it" says about a try, and the record of what the database did for it.
 *
 * Kept apart from the panel so the judgement, which decides whether the page may say a rule held,
 * is tested on its own.
 */

/** Postgres's reply to a refused statement, copied field by field from the error it threw. */
export interface Reply {
    readonly code: string;
    readonly message: string;
    readonly detail?: string;
    readonly hint?: string;
    readonly where?: string;
}

/** A statement as the record shows it. */
export interface Statement extends Omit<Sent, 'error'> {
    readonly reply?: Reply;
}

/** How an answer reads: the rule held, a problem, the check finding something, or news. */
export type Verdict = 'held' | 'problem' | 'found' | 'info';

export interface Answer {
    readonly verdict: Verdict;
    /** The outcome, drawn strong on its own line. */
    readonly title?: string;
    readonly text?: string;
}

/** The word read before each kind of answer. A held rule's title already says it. */
export const PREFIXES = {
    held: '',
    problem: 'Problem:',
    found: 'Found:',
    info: '',
} as const satisfies Record<Verdict, string>;

/** What a screen reader hears for an answer: the word, the title and the message, in order. */
export const spoken = (answer: Answer) =>
    [PREFIXES[answer.verdict], answer.title, answer.text].filter(Boolean).join(' ');

/** An answer as it is seen: its title and its message. */
export const shown = ({ title, text }: Answer) => [title, text].filter(Boolean).join(' ');

const field = (error: object, name: string) => {
    const value: unknown = (error as Record<string, unknown>)[name];
    return typeof value === 'string' && value !== '' ? value : undefined;
};

/**
 * Postgres's reply, where the error came from Postgres, with only the fields psql prints, so the
 * record never shows whatever else an error object carries.
 */
export const replyOf = (error: unknown): Reply | undefined => {
    if (typeof error !== 'object' || error === null) return undefined;
    const code = field(error, 'code');
    const message = field(error, 'message');
    if (code === undefined || message === undefined) return undefined;
    const reply: { -readonly [K in keyof Reply]: Reply[K] } = { code, message };
    for (const name of ['detail', 'hint', 'where'] as const) {
        const value = field(error, name);
        if (value !== undefined) reply[name] = value;
    }
    return reply;
};

/** Postgres's message as a sentence, since its messages end without a stop. */
export const sentence = (message: string) => (/[.!?]$/.test(message) ? message : `${message}.`);

/** What an error that did not come from Postgres says. */
export const messageOf = (error: unknown) =>
    error instanceof Error ? error.message : String(error);

/** The title of a try that proved nothing. */
export const COULD_NOT_RUN = 'This try could not run.';

/** A try that threw before it could show anything, which proves nothing either way. */
export const couldNotRun = (error: unknown): Answer => {
    const reply = replyOf(error);
    return {
        verdict: 'problem',
        title: COULD_NOT_RUN,
        text: reply
            ? `It proves nothing either way. Postgres said: ${reply.message}`
            : `It proves nothing either way. The page said: ${messageOf(error)}`,
    };
};

/**
 * A write the rules should refuse. Only Postgres's refusal with the code the rule raises counts as
 * the rule holding, so a refusal for any other reason is never read as one.
 */
export const judgeRefusal = (
    outcome: { readonly ok: true } | { readonly ok: false; readonly error: unknown },
    expected: string,
    wentThrough: string
): Answer => {
    if (outcome.ok)
        return { verdict: 'problem', title: 'This rule did not hold.', text: wentThrough };
    const reply = replyOf(outcome.error);
    if (!reply) return couldNotRun(outcome.error);
    if (reply.code === expected) {
        return {
            verdict: 'held',
            title: 'Blocked, as it should be.',
            text: `Postgres said: ${reply.message}`,
        };
    }
    return {
        verdict: 'problem',
        title: 'This try proves nothing either way.',
        text: `Postgres refused it for another reason. Postgres said: ${sentence(reply.message)} Press it again, or open "Show what the database did".`,
    };
};

/** A read that names no store, which should see none of any store's stock. */
export const judgeUnnamedRead = (seen: number): Answer =>
    seen === 0
        ? {
              verdict: 'held',
              title: 'Nothing to see, as it should be.',
              text: 'The query ran and got back 0 rows of stock.',
          }
        : {
              verdict: 'problem',
              title: 'This rule did not hold.',
              text: `The query got back ${String(seen)} ${seen === 1 ? 'row' : 'rows'} of stock without naming a store.`,
          };

/** What the daily check said, after a fix where the owner wrote the correcting entry first. */
export const judgeCheck = (problems: number, afterFix: boolean): Answer => {
    if (problems > 0) {
        return {
            verdict: 'found',
            title: 'A bad entry in the history.',
            text: 'The check fixed nothing, so a person decides the fix.',
        };
    }
    return afterFix
        ? {
              verdict: 'held',
              title: 'Fixed, and the check found nothing wrong.',
              text: 'The owner wrote the correcting entry, then the check ran.',
          }
        : { verdict: 'held', title: 'The check found nothing wrong.' };
};

/**
 * The pools one try runs through, and every statement they send, in order. The query log's watcher,
 * where one is given, is told of each too.
 */
export const watchedPools = (demo: Pick<DemoDatabase, 'watched'>, log?: Watch) => {
    const statements: Statement[] = [];
    const { app, owner } = demo.watched((sent) => {
        const { error, ...rest } = sent;
        const reply = error === undefined ? undefined : replyOf(error);
        statements.push(reply ? { ...rest, reply } : rest);
        log?.(sent);
    });
    return { app, owner, statements };
};

const ROLE_NAMES: Readonly<Record<string, string>> = {
    [APP_ROLE]: "the store's login",
    [OWNER_ROLE]: "the database's owner",
};

/** A role in a visitor's words, or its own name where the page has none for it. */
export const roleName = (role: string) => ROLE_NAMES[role] ?? role;

/** Each role the statements ran as, in the order they first did. */
export const rolesOf = (statements: readonly Pick<Sent, 'role'>[]) =>
    [...new Set(statements.map(({ role }) => role))].map((role) => ({
        role,
        name: roleName(role),
    }));

/** The time a try took, the sum of its statements' own times. */
export const totalMs = (statements: readonly Pick<Sent, 'ms'>[]) =>
    statements.reduce((sum, statement) => sum + statement.ms, 0);

/**
 * A time as the page shows it. Browsers coarsen their clock, so a reading of zero says so rather
 * than claiming no time passed. The query log asks for no words for one statement's zero, and leaves
 * its time out.
 */
export const timeIn = (ms: number) => {
    if (ms <= 0) return "faster than this browser's clock can measure";
    const tenths = Math.round(ms * 10) / 10;
    return tenths === 0 ? 'in under 0.1 ms' : `in ${tenths.toFixed(1)} ms`;
};

/** A statement as written in the source, without the indent its template string gave it. */
export const dedent = (text: string) => {
    const lines = text
        .replace(/^\s*\n/, '')
        .trimEnd()
        .split('\n');
    const indents = lines
        .slice(1)
        .filter((line) => line.trim() !== '')
        .map((line) => /^ */.exec(line)?.[0].length ?? 0);
    const least = indents.length > 0 ? Math.min(...indents) : 0;
    return [lines[0]?.trimStart() ?? '', ...lines.slice(1).map((line) => line.slice(least))].join(
        '\n'
    );
};

/** A value as SQL writes it. */
export const literal = (value: unknown) =>
    typeof value === 'string'
        ? `'${value.replaceAll("'", "''")}'`
        : value === undefined
          ? 'null'
          : JSON.stringify(value);

/** A statement as it was sent, with its parameters as comments under it. */
export const written = ({ text, values }: Pick<Sent, 'text' | 'values'>) =>
    [
        dedent(text),
        ...(values ?? []).map((value, index) => `-- $${String(index + 1)} = ${literal(value)}`),
    ].join('\n');

/** Every statement in the order it went, each with its parameters and its own time. */
export const sqlSent = (statements: readonly Statement[]) =>
    statements.map((statement) => `${written(statement)}\n-- ${timeIn(statement.ms)}`).join('\n\n');

/** The codes this page's presses can meet, by the names Postgres's own documentation gives them. */
const CODE_NAMES: Readonly<Record<string, string>> = {
    '23505': 'unique_violation',
    '42501': 'insufficient_privilege',
    P0001: 'raise_exception',
};

/** A refusal as psql prints it. */
export const printed = (reply: Reply) =>
    [
        `ERROR:  ${reply.message}`,
        `SQLSTATE ${reply.code}${CODE_NAMES[reply.code] ? ` (${CODE_NAMES[reply.code]})` : ''}`,
        ...(reply.detail ? [`DETAIL:  ${reply.detail}`] : []),
        ...(reply.hint ? [`HINT:  ${reply.hint}`] : []),
        ...(reply.where ? [`CONTEXT:  ${reply.where}`] : []),
    ].join('\n');

/**
 * What Postgres said to a try: the first refusal, or else the last statement's rows or the rows it
 * wrote. The daily check's findings are given in place of rows, since they are what it said.
 */
export const postgresSaid = (statements: readonly Statement[], findings?: unknown) => {
    const refused = statements.find((statement) => statement.reply);
    if (refused?.reply) return printed(refused.reply);
    if (findings !== undefined) return JSON.stringify(findings, null, 2);
    const last = statements.findLast(
        (statement) => (statement.rows?.length ?? 0) > 0 || (statement.affected ?? 0) > 0
    );
    if (!last) return 'No rows.';
    if ((last.rows?.length ?? 0) > 0) return JSON.stringify(last.rows, null, 2);
    const affected = last.affected ?? 0;
    return `${String(affected)} ${affected === 1 ? 'row' : 'rows'} written.`;
};
