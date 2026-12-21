import type { LoggedPress, LoggedStatement } from '../db/query-log.js';
import {
    dedent,
    literal,
    messageOf,
    printed,
    replyOf,
    roleName,
    timeIn,
    totalMs,
    written,
} from './tries.js';

/*
 * What "Show every query" says about a press, kept apart from the panel so each line of it is
 * tested without a page.
 */

/** Whose words an error is in, and what it said. */
const saidBy = (error: unknown) => {
    const reply = replyOf(error);
    return reply ? `Postgres said: ${reply.message}` : `The page said: ${messageOf(error)}`;
};

/**
 * What stopped a press the page could not answer. A statement that failed in a press the page did
 * answer, such as a retry that meets its own receipt, is part of that answer and gives nothing here.
 */
export const faultOf = ({ thrown }: Pick<LoggedPress, 'thrown'>) => thrown && saidBy(thrown.error);

/**
 * The whole of each statement that only readies or ends a transaction. Matched from end to end, so
 * a query that uses the clock inside a condition of its own is never taken for one.
 */
const HOUSEKEEPING =
    /^(set role \w+|reset role|begin( isolation level [a-z ]+)?|commit|rollback|select set_config\([^()]*\)|select clock_timestamp\(\) as now)$/;

/**
 * The statements a press was made for, with any that failed or that a visitor typed, whatever it
 * was.
 */
export const mainOf = (statements: readonly LoggedStatement[]) =>
    statements.filter(
        ({ text, error, typed }) =>
            typed === true || error !== undefined || !HOUSEKEEPING.test(text.trim())
    );

const counted = (count: number) => `${String(count)} ${count === 1 ? 'row' : 'rows'}`;

/** The statements that mark out a transaction, which give no answer worth showing but a time. */
const MARKS_OUT = /^(begin|commit|rollback)\b/;

/** What came back for a statement that was answered, or nothing where there is only its time. */
export const answerOf = ({ text, count, more, row, affected = 0 }: LoggedStatement) => {
    if (count === undefined || MARKS_OUT.test(text)) return undefined;
    if (count === 1 && row !== undefined) return `1 row came back: ${JSON.stringify(row)}`;
    if (more) return `More than ${counted(count)} came back`;
    if (count > 0) return `${counted(count)} came back`;
    return affected > 0 ? `${counted(affected)} written` : 'No rows';
};

/**
 * How long a press's statements took. Postgres answers with an error of its own too, so only one of
 * the page's own, such as a query it stopped, was no answer from Postgres.
 */
export const endedIn = (statements: readonly LoggedStatement[]) => {
    const ended = statements.some(({ error }) => error !== undefined && !replyOf(error));
    return `${ended ? 'It ended' : 'Postgres answered'} ${timeIn(totalMs(statements))}.`;
};

/** A statement as a block draws it: what went, then the error it met or the comments after it. */
export interface Lines {
    readonly sent: string;
    readonly error?: string;
    readonly after?: string;
}

const cameBack = (statement: LoggedStatement, time?: string): Omit<Lines, 'sent'> => {
    const { error } = statement;
    const answer = error === undefined ? answerOf(statement) : undefined;
    const reply = replyOf(error);
    const after = [answer, time].filter((each) => each !== undefined).map((each) => `-- ${each}`);
    return {
        ...(error !== undefined && { error: reply ? printed(reply) : saidBy(error) }),
        ...(after.length > 0 && { after: after.join('\n') }),
    };
};

/** A main statement, with its values on one line and no time. */
export const shortLines = (statement: LoggedStatement): Lines => {
    const { text, values = [] } = statement;
    const given = values.length > 0 ? `\n-- with ${values.map(literal).join(', ')}` : '';
    return { sent: `${dedent(text)}${given}`, ...cameBack(statement) };
};

/**
 * A statement in full: the role where its connection starts, each value on its own line, and its
 * time, left out where the browser's clock measured nothing.
 */
export const fullLines = (statement: LoggedStatement): Lines => {
    const { role, opens, ms } = statement;
    return {
        sent: `${opens ? `-- As ${role}, ${roleName(role)}\n` : ''}${written(statement)}`,
        ...cameBack(statement, ms > 0 ? timeIn(ms) : undefined),
    };
};
