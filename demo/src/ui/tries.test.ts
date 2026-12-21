import { beforeAll, describe, expect, it } from 'vitest';

import { withTenant } from '../../../src/postgres/pool/connection.js';
import { bootDemoDatabase, type DemoDatabase } from '../db/boot.js';
import { readDatabaseFiles } from '../db/node-files.js';
import { OWNER_ROLE } from '../db/pglite-pool.js';
import {
    ATTEMPTS,
    fixBadEntry,
    lastItem,
    type Pools,
    type Result,
    runDailyCheck,
    writeBadEntry,
} from './attempts.js';
import {
    dedent,
    judgeCheck,
    judgeRefusal,
    judgeUnnamedRead,
    postgresSaid,
    replyOf,
    rolesOf,
    spoken,
    sqlSent,
    type Statement,
    timeIn,
    watchedPools,
} from './tries.js';

/*
 * What "Try to break it" may say about a try. The page says a rule held only when Postgres refused
 * with the code that rule raises, and its record of a try holds that try's statements alone.
 */

let demo: DemoDatabase;

beforeAll(async () => {
    demo = await bootDemoDatabase(await readDatabaseFiles());
}, 60_000);

const thrown = async (work: Promise<unknown>) => {
    try {
        await work;
    } catch (error) {
        return error;
    }
    throw new Error('expected the database to refuse');
};

describe('judging a refusal', () => {
    it('reads a refusal with the expected code as the rule holding', async () => {
        const error = await thrown(demo.app.query('update reservations set quantity = -99'));
        const answer = judgeRefusal({ ok: false, error }, '42501', 'The change went through.');
        expect(answer).toEqual({
            verdict: 'held',
            title: 'Blocked, as it should be.',
            text: 'Postgres said: permission denied for table reservations',
        });
        expect(spoken(answer)).toBe(
            'Blocked, as it should be. Postgres said: permission denied for table reservations'
        );
    });

    it('never reads a refusal for another reason as the rule holding', async () => {
        // A refusal Postgres gives for a mistake in the statement, not for the rule.
        const error = await thrown(demo.app.query('update no_such_table set quantity = -99'));
        const answer = judgeRefusal({ ok: false, error }, '42501', 'The change went through.');
        expect(answer.verdict).toBe('problem');
        expect(spoken(answer)).toBe(
            'Problem: This try proves nothing either way. Postgres refused it for another reason. Postgres said: relation "no_such_table" does not exist. Press it again, or open "Show what the database did".'
        );
    });

    it('reads an error that is not from Postgres as a try that could not run', () => {
        const answer = judgeRefusal({ ok: false, error: new Error('gone') }, '42501', 'x');
        expect(spoken(answer)).toBe(
            'Problem: This try could not run. It proves nothing either way. The page said: gone'
        );
    });

    it('reads a write that went through as the rule failing', () => {
        expect(spoken(judgeRefusal({ ok: true }, '42501', 'The change went through.'))).toBe(
            'Problem: This rule did not hold. The change went through.'
        );
    });
});

describe('the other answers', () => {
    it('reads a read that names no store by the rows it got back', () => {
        expect(spoken(judgeUnnamedRead(0))).toBe(
            'Nothing to see, as it should be. The query ran and got back 0 rows of stock.'
        );
        expect(spoken(judgeUnnamedRead(1))).toBe(
            'Problem: This rule did not hold. The query got back 1 row of stock without naming a store.'
        );
    });

    it('reads the daily check by what it found, and after a fix', () => {
        expect(spoken(judgeCheck(1, false))).toBe(
            'Found: A bad entry in the history. The check fixed nothing, so a person decides the fix.'
        );
        expect(spoken(judgeCheck(0, false))).toBe('The check found nothing wrong.');
        expect(spoken(judgeCheck(0, true))).toBe(
            'Fixed, and the check found nothing wrong. The owner wrote the correcting entry, then the check ran.'
        );
    });
});

describe('the record of a try', () => {
    it("records each statement a try's pools send, the change of role first, and the reply's code", async () => {
        const pools = watchedPools(demo);
        await thrown(pools.owner.query('update reservations set quantity = -99'));
        expect(pools.statements.map((statement) => statement.text)).toEqual([
            'reset role',
            'update reservations set quantity = -99',
        ]);
        expect(rolesOf(pools.statements)).toEqual([
            { role: 'postgres', name: "the database's owner" },
        ]);
        const reply = pools.statements[1]?.reply;
        expect(reply?.code).toBe('P0001');
        expect(reply?.where).toMatch(/reservations_are_append_only/);
        for (const statement of pools.statements) expect(statement.ms).toBeGreaterThanOrEqual(0);
        expect(postgresSaid(pools.statements)).toMatch(
            /^ERROR: {2}reservations is append only, use a compensating entry instead of UPDATE\nSQLSTATE P0001 \(raise_exception\)\nCONTEXT: {2}PL\/pgSQL function reservations_are_append_only\(\)/
        );
    });

    it('records the whole transaction of a write for another store, with its parameters', async () => {
        const pools = watchedPools(demo);
        await thrown(
            withTenant(pools.app, 'acme', (client) =>
                client.query(
                    `insert into reservations (merchant_id, sku, order_id, quantity, reason)
                     values ($1, 'DEMO-1', 'intruder', -1, 'order_placed')`,
                    ['globex']
                )
            )
        );
        expect(rolesOf(pools.statements)).toEqual([
            { role: 'reservations_app', name: "the store's login" },
        ]);
        const sql = sqlSent(pools.statements);
        expect(sql).toContain('set role reservations_app\n');
        expect(sql).toContain('begin isolation level read committed\n');
        expect(sql).toContain(
            "select set_config($1, $2, true)\n-- $1 = 'app.merchant_id'\n-- $2 = 'acme'\n"
        );
        expect(sql).toContain(
            "insert into reservations (merchant_id, sku, order_id, quantity, reason)\nvalues ($1, 'DEMO-1', 'intruder', -1, 'order_placed')\n-- $1 = 'globex'\n"
        );
        expect(sql).toMatch(/\n\nrollback\n-- /);
        expect(pools.statements.find((statement) => statement.reply)?.reply?.code).toBe('42501');
    });

    it("keeps only the reply's own fields from the error", async () => {
        const error = await thrown(demo.owner.query('update reservations set quantity = -99'));
        expect(Object.keys(replyOf(error) ?? {}).sort()).toEqual(['code', 'message', 'where']);
    });

    it('records nothing the live store or another pool sent', async () => {
        const pools = watchedPools(demo);
        await demo.store.readInventory('acme', 'DEMO-1');
        await demo.owner.query('select 1');
        expect(pools.statements).toEqual([]);
    });

    it("keeps the placeholders the database starts with out of every try's record", async () => {
        // What the page sets in place of a password and the stores' keys when the database starts.
        const PLACEHOLDER = 'not-used-in-the-browser';
        const shown = ({ statements, findings }: { statements: Statement[]; findings?: unknown }) =>
            sqlSent(statements) + postgresSaid(statements, findings);

        // A record that read a placeholder would show it, so the check below can fail.
        const reading = watchedPools(demo);
        await reading.owner.query('select api_key_hash from merchants');
        expect(shown(reading)).toContain(PLACEHOLDER);

        const tries: [string, (pools: Pools) => Promise<Result>][] = [
            ...ATTEMPTS.map(
                (attempt) =>
                    [attempt.key, (pools: Pools) => attempt.run(pools, 'acme')] as [
                        string,
                        (pools: Pools) => Promise<Result>,
                    ]
            ),
        ];
        const entry = { merchantId: 'acme', sku: lastItem('acme') };
        tries.push(
            ['bad entry', (pools) => writeBadEntry(pools, entry, 'An item')],
            ['check', runDailyCheck],
            ['fix', (pools) => fixBadEntry(pools, entry)]
        );
        for (const [name, run] of tries) {
            const pools = watchedPools(demo);
            const { findings } = await run(pools);
            expect(pools.statements.length, name).toBeGreaterThan(0);
            expect(shown({ statements: pools.statements, findings }), name).not.toContain(
                PLACEHOLDER
            );
        }
    });

    it('runs as the owner the record names once the role is reset', async () => {
        const pools = watchedPools(demo);
        const { rows } = await pools.owner.query<{ user: string }>('select current_user as user');
        expect(rows[0]?.user).toBe(OWNER_ROLE);
    });
});

describe('how the record reads', () => {
    it('shows a time to a tenth of a millisecond, and says when the clock is too coarse', () => {
        expect(timeIn(1.26)).toBe('in 1.3 ms');
        expect(timeIn(0.01)).toBe('in under 0.1 ms');
        expect(timeIn(0)).toBe("faster than this browser's clock can measure");
    });

    it('trims only the indent a template string gave a statement', () => {
        expect(
            dedent(
                'insert into t (a)\n         values ($1)\n             on conflict do nothing\n     '
            )
        ).toBe('insert into t (a)\nvalues ($1)\n    on conflict do nothing');
    });
});
