import { describe, expect, it } from 'vitest';

import type { LoggedStatement } from '../db/query-log.js';
import { answerOf, endedIn, faultOf, fullLines, mainOf, shortLines } from './queries.js';

/*
 * How "Show every query" reads. A statement that failed always says so, whoever raised the error,
 * and one that was answered says what came back.
 */

const statement = (text: string, rest: Partial<LoggedStatement> = {}): LoggedStatement => ({
    text,
    role: 'reservations_app',
    ms: 1.26,
    ...rest,
});

const refused = Object.assign(new Error('permission denied for table reservations'), {
    code: '42501',
});

describe('how long a press took', () => {
    it.each([
        ['an answer', undefined, 'Postgres answered in 2.5 ms.'],
        ["Postgres's own error", refused, 'Postgres answered in 2.5 ms.'],
        ["an error of the page's own", new Error('It was stopped.'), 'It ended in 2.5 ms.'],
    ])('says whose ending %s was', (_, error, says) => {
        expect(endedIn([statement('begin'), statement('select 1', { error })])).toBe(says);
    });
});

describe('what a statement got back', () => {
    it.each([
        ['one row, with the row itself', { count: 1, row: { n: 0 } }, '1 row came back: {"n":0}'],
        ['many rows', { count: 3 }, '3 rows came back'],
        ['no rows', { count: 0 }, 'No rows'],
        ['one row written', { count: 0, affected: 1 }, '1 row written'],
        ['many rows written', { count: 0, affected: 2 }, '2 rows written'],
    ])('says %s', (_, answer, says) => {
        expect(answerOf(statement('select', answer))).toBe(says);
    });

    it.each(['begin isolation level repeatable read', 'commit', 'rollback'])(
        'gives "%s" a time and nothing more',
        (text) => {
            expect(fullLines(statement(text, { count: 0 }))).toEqual({
                sent: text,
                after: '-- in 1.3 ms',
            });
        }
    );
});

describe('how a statement is written', () => {
    it('names the role where a connection starts, and nowhere else', () => {
        expect(fullLines(statement('set role reservations_app', { opens: true })).sent).toBe(
            "-- As reservations_app, the store's login\nset role reservations_app"
        );
        expect(fullLines(statement('select 1')).sent).toBe('select 1');
    });

    it('puts the parameters under the statement, then its answer and its time', () => {
        const { sent, after } = fullLines(
            statement('select a\n        from t\n        where b = $1', {
                values: ["it's"],
                count: 0,
            })
        );
        expect(`${sent}\n${after}`).toBe(
            "select a\nfrom t\nwhere b = $1\n-- $1 = 'it''s'\n-- No rows\n-- in 1.3 ms"
        );
    });

    it("leaves a time out where the browser's clock measured nothing", () => {
        expect(fullLines(statement('begin', { count: 0, ms: 0 }))).toEqual({ sent: 'begin' });
        expect(fullLines(statement('select 1', { count: 0, ms: 0 })).after).toBe('-- No rows');
    });

    it("prints Postgres's error, and says whose words any other error is", () => {
        expect(fullLines(statement('update t', { error: refused })).error).toBe(
            'ERROR:  permission denied for table reservations\nSQLSTATE 42501 (insufficient_privilege)'
        );
        const gone = fullLines(statement('update t', { error: new Error('gone') }));
        expect(gone).toMatchObject({ error: 'The page said: gone', after: '-- in 1.3 ms' });
    });
});

describe('the main statements', () => {
    const housekeeping = [
        'set role reservations_app',
        'reset role',
        'begin',
        'begin isolation level repeatable read',
        'select set_config($1, $2, true)',
        'select clock_timestamp() as now',
        'commit',
        'rollback',
    ];

    it('leave out what readies and ends a transaction, and nothing else', () => {
        const main = [
            'select sku from stock',
            "select set_config('a', 'b', true), sku from stock",
            'select sku from reservations where expires_at <= clock_timestamp()',
        ];
        const all = [...housekeeping, ...main].map((text) => statement(text, { count: 0 }));
        expect(mainOf(all).map(({ text }) => text)).toEqual(main);
    });

    it.each(housekeeping)('keep "%s" when it failed', (text) => {
        const failed = statement(text, { opens: true, error: refused });
        expect(mainOf([failed])).toEqual([failed]);
        expect(shortLines(failed)).toEqual({
            sent: text,
            error: expect.stringContaining('SQLSTATE 42501') as string,
        });
    });

    it('give the values on one line, then the answer, and no time', () => {
        const values = ['acme', "it's", null, -1];
        expect(
            shortLines(
                statement('insert into t\n    values ($1)', { values, count: 0, affected: 1 })
            )
        ).toEqual({
            sent: "insert into t\nvalues ($1)\n-- with 'acme', 'it''s', null, -1",
            after: '-- 1 row written',
        });
    });
});

describe('a press the page could not answer', () => {
    it.each([
        ['Postgres', refused, `Postgres said: ${refused.message}`],
        ['the page', new Error('gone'), 'The page said: gone'],
    ])('says what stopped it, in the words of %s', (_, error, says) => {
        expect(faultOf({ thrown: { error } })).toBe(says);
    });

    it('is the only kind that says so', () => {
        expect(faultOf({})).toBeUndefined();
    });
});
