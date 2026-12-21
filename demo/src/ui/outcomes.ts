import type { Ending, Ran } from '../db/copy.js';
import { LONGEST_LOGGED, MOST_ROWS } from '../db/copy-limits.js';
import type { Refused } from '../db/copy-worker.js';
import type { Sent } from '../db/pglite-pool.js';
import { type Reply, sentence } from './tries.js';

/*
 * What "Write your own query" says for each way a run can end, kept apart from the panel so every
 * sentence is tested without a page.
 */

/** The rows shown before "Show all". */
export const FIRST_ROWS = 10;

/** What one run came to, or a reset, or a copy that could not be used. */
export type Outcome = Ran | { readonly kind: 'reset' } | { readonly kind: 'not-made' };

const counted = (count: number) => `${String(count)} ${count === 1 ? 'row' : 'rows'}`;

const ENDED: Readonly<Record<Ending, string>> = {
    time: 'Your query was stopped after 5 seconds.',
    visitor: 'You stopped your query.',
    failed: 'The copy failed while it ran your query.',
};

/** The outcome in one sentence, which is what the query log keeps too. */
export const headline = (outcome: Outcome): string => {
    switch (outcome.kind) {
        case 'reset':
            return 'The copy was cleared.';
        case 'not-made':
            return 'The copy could not be used, so your query did not run.';
        case 'ended':
            return ENDED[outcome.by];
        case 'refused':
            return 'Postgres answered with an error.';
        case 'answered': {
            const { columns, found, changed } = outcome;
            if (changed) return `Your query changed ${counted(changed)} in the copy.`;
            if (found > MOST_ROWS) {
                return `Your query found more than ${String(MOST_ROWS)} rows.`;
            }
            if (found > 0) return `Your query found ${counted(found)}.`;
            return columns || changed === 0
                ? 'Your query ran and found no rows.'
                : 'Your query ran.';
        }
    }
};

/** Which rows of an answer are on show, where it is not all of them. */
export const whichRows = (shown: number, found: number) => {
    if (shown >= found) return undefined;
    return shown === 1 ? 'This is the first.' : `These are the first ${String(shown)}.`;
};

const FRESH = 'Your next query runs in a fresh copy of the store.';

/** What follows the headline, for an outcome that has more to say. */
export const rest = (outcome: Outcome): string | undefined => {
    switch (outcome.kind) {
        case 'reset':
            return FRESH;
        case 'not-made':
            return 'Press "Run it" to try again in a fresh copy of the store.';
        case 'ended':
            return `Any changes you made in the copy are gone. ${FRESH} The store above is untouched.`;
        case 'refused':
            return outcome.message.text;
        case 'answered':
            return undefined;
    }
};

/** What was left out of an answer, and what was undone after it. */
export const notes = (outcome: Outcome): readonly string[] => {
    if (outcome.kind !== 'answered' && outcome.kind !== 'refused') return [];
    const said: string[] = [];
    if (outcome.kind === 'refused') {
        const { message, detail, hint, where } = outcome;
        if ([message, detail, hint, where].some((part) => part?.cut)) {
            said.push('Parts of an error longer than 1,000 characters are cut.');
        }
    } else {
        if (outcome.rows.some((row) => row.some((value) => value?.cut && value.text !== ''))) {
            said.push('Values longer than 100 characters are cut.');
        }
        if (outcome.cut) said.push('The answer was too long to show in full.');
    }
    if (outcome.leftOpen) said.push('Your query left a transaction open, so it was rolled back.');
    return said;
};

/** Said of a copy older than the store above. */
export const CHANGED =
    'The store above has changed since this copy was made. Reset the copy to see it.';

/**
 * What a screen reader hears, once, with no value from any row in it. A run on a copy older than
 * the store says so here, since nothing is said as the store changes.
 */
export const spokenOf = (outcome: Outcome, older = false) =>
    [
        headline(outcome),
        outcome.kind === 'answered' &&
            whichRows(Math.min(outcome.rows.length, FIRST_ROWS), outcome.found),
        outcome.kind === 'refused'
            ? `${sentence(outcome.message.text)} Error ${outcome.code}.`
            : rest(outcome),
        ...notes(outcome),
        older && CHANGED,
    ]
        .filter(Boolean)
        .join(' ');

/** Postgres's reply by its named fields, as the page prints one. */
export const replyIn = ({ code, message, detail, hint, where }: Refused): Reply => ({
    code,
    message: message.text,
    ...(detail && { detail: detail.text }),
    ...(hint && { hint: hint.text }),
    ...(where && { where: where.text }),
});

/**
 * A run as the query log keeps it: the statement cut to a length, the role the page chose, and what
 * came back as a count or as the error's named fields, never a row.
 */
export const logged = (text: string, role: string, ran: Ran): Sent => ({
    text: text.length > LONGEST_LOGGED ? `${text.slice(0, LONGEST_LOGGED)}\n-- (cut)` : text,
    role,
    typed: true,
    ms: ran.ms,
    ...(ran.kind === 'ended' && { error: new Error(headline(ran)) }),
    ...(ran.kind === 'refused' && { error: replyIn(ran) }),
    ...(ran.kind === 'answered' && {
        ...((ran.columns ?? ran.changed) !== undefined && {
            count: Math.min(ran.found, MOST_ROWS),
            more: ran.found > MOST_ROWS,
        }),
        affected: ran.changed,
    }),
});
