import { describe, expect, it } from 'vitest';

import type { Answered, Refused } from '../db/copy-worker.js';
import { createQueryLog } from '../db/query-log.js';
import {
    CHANGED,
    headline,
    logged,
    notes,
    type Outcome,
    rest,
    spokenOf,
    whichRows,
} from './outcomes.js';
import { fullLines, mainOf } from './queries.js';

/*
 * What "Write your own query" says of each outcome, and what the query log keeps of one.
 */

const answer = (given: Partial<Answered> = {}): Answered => ({
    kind: 'answered',
    ms: 1.26,
    rows: [],
    found: 0,
    cut: false,
    leftOpen: false,
    ...given,
});
const columns = [{ name: 'sku', number: false }];
const rows = (count: number, text = 'secret') =>
    Array.from({ length: count }, () => [{ text, cut: false }]);
const found = (count: number) =>
    answer({ columns, rows: rows(Math.min(count, 100)), found: count });

const refusal: Refused = {
    kind: 'refused',
    ms: 1.26,
    code: '42501',
    message: { text: 'permission denied for table reservations', cut: false },
    leftOpen: false,
};

const GONE =
    'Any changes you made in the copy are gone. Your next query runs in a fresh copy of the store. The store above is untouched.';

describe('what is said of an outcome', () => {
    it.each<[string, Outcome]>([
        ['Your query found 1 row.', found(1)],
        ['Your query found 10 rows.', found(10)],
        ['Your query found 40 rows. These are the first 10.', found(40)],
        ['Your query found 100 rows. These are the first 10.', found(100)],
        ['Your query found more than 100 rows. These are the first 10.', found(101)],
        ['Your query ran and found no rows.', found(0)],
        ['Your query ran and found no rows.', answer({ changed: 0 })],
        ['Your query changed 1 row in the copy.', answer({ changed: 1 })],
        ['Your query changed 3 rows in the copy.', answer({ changed: 3 })],
        ['Your query ran.', answer()],
        [
            'Your query ran. Your query left a transaction open, so it was rolled back.',
            answer({ leftOpen: true }),
        ],
        [
            'Postgres answered with an error. permission denied for table reservations. Error 42501.',
            refusal,
        ],
        [
            `Your query was stopped after 5 seconds. ${GONE}`,
            { kind: 'ended', by: 'time', ms: 5000 },
        ],
        [`You stopped your query. ${GONE}`, { kind: 'ended', by: 'visitor', ms: 1 }],
        [
            `The copy failed while it ran your query. ${GONE}`,
            { kind: 'ended', by: 'failed', ms: 1 },
        ],
        [
            'The copy was cleared. Your next query runs in a fresh copy of the store.',
            { kind: 'reset' },
        ],
        [
            'The copy could not be used, so your query did not run. Press "Run it" to try again in a fresh copy of the store.',
            { kind: 'not-made' },
        ],
    ])('is "%s"', (says, outcome) => {
        expect(spokenOf(outcome)).toBe(says);
    });

    it.each<[string, Outcome]>([
        ['Your query found 1 row.', found(1)],
        [
            'Postgres answered with an error. permission denied for table reservations. Error 42501.',
            refusal,
        ],
    ])('says "%s" of an older copy, then that the store has changed since', (says, outcome) => {
        expect(spokenOf(outcome, true)).toBe(`${says} ${CHANGED}`);
    });

    it('says when something was cut, and never says a value', () => {
        const cut = answer({ columns, rows: [[{ text: 'secret', cut: true }]], found: 1 });
        expect(notes(cut)).toEqual(['Values longer than 100 characters are cut.']);
        expect(spokenOf(cut)).not.toContain('secret');
        expect(notes(answer({ columns, rows: rows(3), found: 9, cut: true }))).toEqual([
            'The answer was too long to show in full.',
        ]);
        expect(notes({ ...refusal, detail: { text: 'd', cut: true } })).toEqual([
            'Parts of an error longer than 1,000 characters are cut.',
        ]);
        expect(whichRows(1, 5)).toBe('This is the first.');
        expect(rest(found(3))).toBeUndefined();
    });
});

describe('a run in the query log', () => {
    const entry = async (text: string, outcome: Parameters<typeof logged>[2]) => {
        const log = createQueryLog();
        await log.press(
            { title: 'Run it', answer: () => headline(outcome), failed: '' },
            (watch) => {
                watch(logged(text, 'reservations_app', outcome));
                return Promise.resolve();
            }
        );
        const [press] = log.presses().kept;
        const statement = press?.statements[0];
        if (!press || !statement) throw new Error('the press was not kept');
        return { press, statement };
    };

    it('keeps a count of the rows and none of them', async () => {
        for (const count of [1, 3]) {
            const { press, statement } = await entry('select sku from stock', found(count));
            expect(JSON.stringify(press)).not.toContain('secret');
            expect(fullLines(statement).after).toBe(
                `-- ${count === 1 ? '1 row' : '3 rows'} came back\n-- in 1.3 ms`
            );
        }
    });

    it.each([
        ['select 1 where false', found(0), '-- No rows\n-- in 1.3 ms'],
        ['select 100', found(100), '-- 100 rows came back\n-- in 1.3 ms'],
        ['select 101', found(101), '-- More than 100 rows came back\n-- in 1.3 ms'],
        ['insert into t', answer({ changed: 2 }), '-- 2 rows written\n-- in 1.3 ms'],
        ['create table t ()', answer(), '-- in 1.3 ms'],
    ])('says what "%s" got back', async (text, outcome, after) => {
        expect(fullLines((await entry(text, outcome)).statement)).toEqual({ sent: text, after });
    });

    it('cuts a long statement, and names the role the page chose', async () => {
        const text = `set role postgres -- ${'x'.repeat(50_000)}`;
        const { statement } = await entry(text, answer());
        expect(statement.role).toBe('reservations_app');
        expect(statement.text).toBe(`${text.slice(0, 2000)}\n-- (cut)`);
    });

    it.each(['begin', 'set role postgres', 'rollback'])(
        'shows a typed "%s" as what the press was for',
        async (text) => {
            const { press } = await entry(text, answer());
            expect(mainOf(press.statements).map((each) => each.text)).toEqual([text]);
        }
    );

    it("keeps Postgres's error by its named fields, and a stop in the page's words", async () => {
        const error = await entry('delete from reservations', refusal);
        expect(error.statement.error).toEqual({
            code: '42501',
            message: 'permission denied for table reservations',
        });
        const stop = await entry('select', { kind: 'ended', by: 'time', ms: 5000 });
        expect(fullLines(stop.statement).error).toBe(
            'The page said: Your query was stopped after 5 seconds.'
        );
    });
});
