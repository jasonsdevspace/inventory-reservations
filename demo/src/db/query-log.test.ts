import { beforeAll, describe, expect, it } from 'vitest';

import { withTenant } from '../../../src/postgres/pool/connection.js';
import { bootDemoDatabase, type DemoDatabase } from './boot.js';
import { readDatabaseFiles } from './node-files.js';
import type { Sent, Watch } from './pglite-pool.js';
import { createQueryLog, PRESSES_KEPT, type QueryLog } from './query-log.js';

/*
 * The query log, filled by the service's own store on Postgres in the page. What it says a press
 * sent is that press's statements and no others, whatever else the page was sending meanwhile.
 */

const strict = { kind: 'strict' } as const;
let demo: DemoDatabase;

beforeAll(async () => {
    demo = await bootDemoDatabase(await readDatabaseFiles());
}, 60_000);

const sent = (text: string, rest: Partial<Sent> = {}): Sent => ({
    text,
    role: 'reservations_app',
    ms: 1,
    ...rest,
});

/** A press's words, where what it answers is not what is tested. */
const named = (title: string) => ({ title, answer: () => 'answered', failed: 'failed' });

/** A press that sends one statement of its own. */
const pressed = (log: QueryLog, title: string) =>
    log.press(named(title), (watch) => {
        watch(sent(title));
        return Promise.resolve();
    });

const texts = (statements: readonly { readonly text: string }[] | undefined) =>
    (statements ?? []).map(({ text }) => text);

const failure = async (work: Promise<unknown>) => {
    try {
        await work;
    } catch (error) {
        return error;
    }
    throw new Error('expected the work to fail');
};

describe('the presses kept', () => {
    it('keeps the newest, newest first, and counts the ones it dropped', async () => {
        const log = createQueryLog();
        for (let press = 1; press <= PRESSES_KEPT; press += 1) {
            await pressed(log, `press ${String(press)}`);
        }
        expect(log.presses().dropped).toBe(0);
        await pressed(log, 'one more');
        await pressed(log, 'and another');

        const { kept, dropped } = log.presses();
        expect(kept).toHaveLength(PRESSES_KEPT);
        expect(dropped).toBe(2);
        expect(kept[0]).toMatchObject({ number: PRESSES_KEPT + 2, title: 'and another' });
        expect(kept.at(-1)).toMatchObject({ number: 3, title: 'press 3' });
    });

    it('lists presses in the order they were made, not the order they ended', async () => {
        const log = createQueryLog();
        let end = () => undefined as void;
        const slow = log.press(
            named('slow'),
            () => new Promise<void>((resolve) => (end = resolve))
        );
        await pressed(log, 'quick');
        end();
        await slow;
        expect(log.presses().kept.map(({ title }) => title)).toEqual(['quick', 'slow']);
    });

    it('tells whoever listens of a press, until they stop', async () => {
        const log = createQueryLog();
        let told = 0;
        const stop = log.subscribe(() => (told += 1));
        await pressed(log, 'heard');
        stop();
        await pressed(log, 'unheard');
        expect(told).toBe(1);
    });

    it('is handed in to the database, which writes nothing in it while it starts', async () => {
        const log = createQueryLog();
        await pressed(log, 'before');
        const other = await bootDemoDatabase(await readDatabaseFiles(), log);
        expect(other.log).toBe(log);
        expect(log.presses().kept.map(({ title }) => title)).toEqual(['before']);
        expect(log.ownReads().times).toBe(0);
        await other.db.close();
    }, 60_000);
});

describe("a press's statements", () => {
    it('keeps an order in the order it was sent, as the role its connection was given', async () => {
        await demo.log.press(named('Place an order'), (watch) =>
            demo
                .watched(watch)
                .store.placeOrder(
                    { merchantId: 'acme', sku: 'DEMO-1', orderId: 'logged', quantity: 1 },
                    strict
                )
        );
        const statements = demo.log.presses().kept[0]?.statements;
        expect(texts(statements).map((text) => text.trim().split(/\s+/).slice(0, 2))).toEqual([
            ['set', 'role'],
            ['begin'],
            ['select', 'set_config($1,'],
            ['select', 'sku,'],
            ['select', 'sku,'],
            ['select', 'clock_timestamp()'],
            ['insert', 'into'],
            ['commit'],
        ]);
        expect(statements?.map(({ role }) => role)).toEqual(
            Array.from({ length: 8 }, () => 'reservations_app')
        );
        expect(statements?.map(({ opens }) => opens ?? false)).toEqual([
            true,
            ...Array.from({ length: 7 }, () => false),
        ]);
    });

    it('takes a role from the connection and never from what a statement says', async () => {
        await demo.log.press(named('both'), async (watch) => {
            const { app, owner } = demo.watched(watch);
            await owner.query("select 'set role reservations_app'");
            await app.query("select 'reset role'");
            await owner.query('set role reservations_app');
        });
        expect(demo.log.presses().kept[0]?.statements.map(({ role }) => role)).toEqual([
            'postgres',
            'postgres',
            'reservations_app',
            'reservations_app',
            'postgres',
            'postgres',
        ]);
    });

    it('keeps the row where there was exactly one, and only counts more or none', async () => {
        await demo.log.press(named('rows'), async (watch) => {
            const { owner } = demo.watched(watch);
            await owner.query('select 0 as n');
            await owner.query('select n from generate_series(1, 3) as n');
            await owner.query('select 1 as n where false');
        });
        const statements = demo.log.presses().kept[0]?.statements ?? [];
        const answers = statements.filter(({ opens }) => !opens);
        expect(answers.map(({ count, row }) => ({ count, row }))).toEqual([
            { count: 1, row: { n: 0 } },
            { count: 3, row: undefined },
            { count: 0, row: undefined },
        ]);
        // Every row the database sent back is let go, but for the one kept.
        expect(statements.filter((each) => 'rows' in each)).toEqual([]);
    });

    it('keeps an error with no Postgres code, and hands the press its failure', async () => {
        const log = createQueryLog();
        const gone = new Error('the database stopped');
        const work = (watch: Watch) => {
            watch(sent('select 1', { error: gone }));
            return Promise.reject(gone);
        };
        expect(await failure(log.press(named('stopped'), work))).toBe(gone);
        expect(log.presses().kept[0]).toMatchObject({ answer: 'failed', thrown: { error: gone } });
        expect(log.presses().kept[0]?.statements[0]?.error).toBe(gone);
    });

    it('keeps the answer the page gave from the result, and no failure for it', async () => {
        const log = createQueryLog();
        await log.press(
            { ...named('order'), answer: (left: number) => `${String(left)} left.` },
            () => Promise.resolve(3)
        );
        expect(log.presses().kept[0]).toMatchObject({ answer: '3 left.' });
        expect(log.presses().kept[0]).not.toHaveProperty('thrown');
    });

    it('keeps the rollback sent after a press has failed on its connection', async () => {
        const gone = new Error('gone');
        await failure(
            demo.log.press(named('given up'), (watch) =>
                withTenant(demo.watched(watch).app, 'acme', () => Promise.reject(gone))
            )
        );
        // The next statement on the one session waits for that rollback.
        await demo.owner.query('select 1');
        expect(texts(demo.log.presses().kept[0]?.statements).at(-1)).toBe('rollback');
        expect(demo.log.presses().kept.filter(({ title }) => title === 'given up')).toEqual([
            expect.objectContaining({ answer: 'failed', thrown: { error: gone } }),
        ]);
    });
});

describe("the page's own reads", () => {
    it('counts them apart from the presses, and keeps the latest, failed or not', async () => {
        const log = createQueryLog();
        await pressed(log, 'a press');
        await log.read((watch) => {
            watch(sent('first'));
            return Promise.resolve();
        });
        const gone = new Error('gone');
        await failure(
            log.read((watch) => {
                watch(sent('second', { error: gone }));
                return Promise.reject(gone);
            })
        );
        expect(log.presses().kept.map(({ title }) => title)).toEqual(['a press']);
        expect(log.ownReads()).toMatchObject({
            times: 2,
            latest: [{ text: 'second', error: gone }],
        });
    });

    it("leaves a press its own statements when a reread falls between the press's transactions", async () => {
        const command = {
            merchantId: 'acme',
            sku: 'DEMO-PLENTIFUL',
            orderId: 'twice',
            quantity: 1,
        };
        const key = { merchantId: 'acme', key: 'twice', endpoint: 'place', requestHash: 'h' };
        await demo.store.placeOrder(command, strict, key);

        // A retry meets the receipt in one transaction, then reads the first answer in another, and
        // the one session is handed out in turn, so a read asked for now runs between the two.
        const order: string[] = [];
        const noting =
            (who: string, watch: Watch): Watch =>
            (each) => {
                order.push(who);
                watch(each);
            };
        const press = demo.log.press(named('Retry the last order'), (watch) =>
            demo.watched(noting('press', watch)).store.placeOrder(command, strict, key)
        );
        const read = demo.log.read((watch) =>
            demo.watched(noting('read', watch)).store.readInventory('acme', 'DEMO-1')
        );
        expect((await press).kind).toBe('replayed');
        await read;
        expect(order.filter((who, at) => who !== order[at - 1])).toEqual([
            'press',
            'read',
            'press',
        ]);

        const statements = demo.log.presses().kept[0]?.statements;
        expect(statements).toHaveLength(order.filter((who) => who === 'press').length);
        expect(texts(statements)).not.toContain('begin isolation level repeatable read');
        expect(statements?.filter(({ opens }) => opens)).toHaveLength(2);
        const { latest } = demo.log.ownReads();
        expect(texts(latest)).toContain('begin isolation level repeatable read');
        expect(latest.filter(({ opens }) => opens)).toHaveLength(1);
    });
});
