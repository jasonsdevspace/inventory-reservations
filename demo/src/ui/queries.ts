import type { LoggedPress, LoggedStatement } from '../db/query-log.js';
import { messageOf, printed, replyOf, roleName, timeIn, written } from './tries.js';

/*
 * What "Show every query" says about a press, kept apart from the panel so each line of it is
 * tested without a page.
 */

/** A press's first error: its badge, its sentence, and whether Postgres gave it. */
export const faultOf = ({ statements }: Pick<LoggedPress, 'statements'>) => {
    const failed = statements.find(({ error }) => error !== undefined);
    if (!failed) return undefined;
    const reply = replyOf(failed.error);
    return reply
        ? { badge: `Error ${reply.code}`, says: `Postgres said: ${reply.message}` }
        : { badge: 'Error', says: `The page said: ${messageOf(failed.error)}` };
};

const counted = (count: number) => `${String(count)} ${count === 1 ? 'row' : 'rows'}`;

/** The statements that mark out a transaction, which give no answer worth showing but a time. */
const MARKS_OUT = /^(begin|commit|rollback)\b/;

/** What came back for a statement that was answered, or nothing where there is only its time. */
export const answerOf = ({ text, count, row, affected = 0 }: LoggedStatement) => {
    if (count === undefined || MARKS_OUT.test(text)) return undefined;
    if (count === 1) return `1 row came back: ${JSON.stringify(row)}`;
    if (count > 1) return `${counted(count)} came back`;
    return affected > 0 ? `${counted(affected)} written` : 'No rows';
};

/** A statement as the block draws it: what went, the error it met, and the comments after it. */
export const linesOf = (statement: LoggedStatement) => {
    const { role, opens, error, ms } = statement;
    const reply = error === undefined ? undefined : replyOf(error);
    const answer = error === undefined ? answerOf(statement) : undefined;
    return {
        sent: `${opens ? `-- As ${role}, ${roleName(role)}\n` : ''}${written(statement)}`,
        ...(error !== undefined && {
            error: reply ? printed(reply) : `The page said: ${messageOf(error)}`,
        }),
        after: `${answer === undefined ? '' : `-- ${answer}\n`}-- ${timeIn(ms)}`,
    };
};
