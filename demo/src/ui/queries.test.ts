import { describe, expect, it } from 'vitest';

import type { LoggedStatement } from '../db/query-log.js';
import { answerOf, faultOf, linesOf } from './queries.js';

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
            expect(linesOf(statement(text, { count: 0 }))).toEqual({
                sent: text,
                after: '-- in 1.3 ms',
            });
        }
    );
});

describe('how a statement is written', () => {
    it('names the role where a connection starts, and nowhere else', () => {
        expect(linesOf(statement('set role reservations_app', { opens: true })).sent).toBe(
            "-- As reservations_app, the store's login\nset role reservations_app"
        );
        expect(linesOf(statement('select 1')).sent).toBe('select 1');
    });

    it('puts the parameters under the statement, then its answer and its time', () => {
        const { sent, after } = linesOf(
            statement('select a\n        from t\n        where b = $1', {
                values: ["it's"],
                count: 0,
            })
        );
        expect(`${sent}\n${after}`).toBe(
            "select a\nfrom t\nwhere b = $1\n-- $1 = 'it''s'\n-- No rows\n-- in 1.3 ms"
        );
    });

    it("prints Postgres's error, and says whose words any other error is", () => {
        expect(linesOf(statement('update t', { error: refused })).error).toBe(
            'ERROR:  permission denied for table reservations\nSQLSTATE 42501 (insufficient_privilege)'
        );
        const gone = linesOf(statement('update t', { error: new Error('gone') }));
        expect(gone).toMatchObject({ error: 'The page said: gone', after: '-- in 1.3 ms' });
    });
});

describe("a press's error", () => {
    it.each([
        ['from Postgres', refused, 'Error 42501', `Postgres said: ${refused.message}`],
        ['with no Postgres code', new Error('gone'), 'Error', 'The page said: gone'],
    ])('is the first it met, %s', (_, error, badge, says) => {
        const statements = [statement('begin'), statement('x', { error }), statement('y')];
        expect(faultOf({ statements })).toEqual({ badge, says });
    });

    it('is nothing where every statement was answered', () => {
        expect(faultOf({ statements: [statement('begin')] })).toBeUndefined();
    });
});
