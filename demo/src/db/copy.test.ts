import { PGlite } from '@electric-sql/pglite';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createStore } from '../../../src/postgres/store/store.js';
import { APP_ROLE, bootDemoDatabase, type DemoDatabase } from './boot.js';
import { type Copy, type CopyWorker, createCopy, type Ran } from './copy.js';
import { LONGEST_ANSWER, LONGEST_PART, LONGEST_RUN_MS, LONGEST_VALUE } from './copy-limits.js';
import type { Answered, Ask, Refused, Reply } from './copy-worker.js';
import { readDatabaseFiles } from './node-files.js';
import { createPglitePool } from './pglite-pool.js';

/*
 * The copy a visitor's queries run in. Most of it runs the worker's own file on Postgres, with the
 * messages between it and the page cloned as a browser clones them. What only an ending can show
 * runs on a worker that answers when the test says so.
 */

const strict = { kind: 'strict' } as const;
let demo: DemoDatabase;

beforeAll(async () => {
    demo = await bootDemoDatabase(await readDatabaseFiles());
}, 60_000);

afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
});

/** The worker's own file, run here in a scope of its own. */
const realWorker = (): CopyWorker => {
    const worker: CopyWorker = {
        postMessage: (ask) => {
            void loaded.then(() => scope.onmessage?.({ data: structuredClone(ask) }));
        },
        terminate: () => {
            scope.onmessage = null;
        },
        onmessage: null,
        onerror: null,
    };
    const scope: {
        onmessage: ((event: { readonly data: Ask }) => void) | null;
        postMessage: (reply: Reply) => void;
    } = {
        onmessage: null,
        postMessage: (reply) => worker.onmessage?.({ data: structuredClone(reply) }),
    };
    vi.resetModules();
    vi.stubGlobal('self', scope);
    const loaded = import('./copy-worker.js');
    return worker;
};

/** Runs one statement as the page does, and fails where the copy could not be readied. */
const run = async (copy: Copy, text: string, merchantId = 'acme'): Promise<Ran> => {
    expect(await copy.ready(APP_ROLE, merchantId)).toBeUndefined();
    return copy.run(text);
};

const answered = async (copy: Copy, text: string, merchantId?: string): Promise<Answered> => {
    const ran = await run(copy, text, merchantId);
    if (ran.kind !== 'answered') throw new Error(`expected an answer, got ${JSON.stringify(ran)}`);
    return ran;
};

const refused = async (copy: Copy, text: string): Promise<Refused> => {
    const ran = await run(copy, text);
    if (ran.kind !== 'refused') throw new Error(`expected an error, got ${JSON.stringify(ran)}`);
    return ran;
};

const texts = ({ rows }: Answered) => rows.map((row) => row.map((value) => value?.text ?? null));

describe('a query in the copy', () => {
    let copy: Copy;
    beforeEach(() => {
        copy = createCopy({ archive: demo.archive, files: demo.files, start: realWorker });
    });

    it('finds an order placed in the live store, as the role and the store the page chose', async () => {
        await demo.store.placeOrder(
            { merchantId: 'acme', sku: 'DEMO-PLENTIFUL', orderId: 'placed-above', quantity: 1 },
            strict
        );
        const found = "select sku from reservations where order_id = 'placed-above'";
        expect(texts(await answered(copy, found))).toEqual([['DEMO-PLENTIFUL']]);
        expect(texts(await answered(copy, found, 'globex'))).toEqual([]);
        expect(
            texts(await answered(copy, "select current_user, current_setting('app.merchant_id')"))
        ).toEqual([['reservations_app', 'acme']]);
    });

    it('shows two columns of one name, a very large number, a null, an empty value and bytes', async () => {
        const answer = await answered(
            copy,
            "select 1 as n, 2 as n, 9223372036854775807 as big, null as none, '' as blank, 'ab'::bytea as bytes"
        );
        expect(answer.columns?.map(({ name }) => name)).toEqual([
            'n',
            'n',
            'big',
            'none',
            'blank',
            'bytes',
        ]);
        expect(answer.columns?.map(({ number }) => number)).toEqual([
            true,
            true,
            true,
            false,
            false,
            false,
        ]);
        expect(texts(answer)).toEqual([['1', '2', '9223372036854775807', null, '', '\\x6162']]);
    });

    it('stops at a hundred rows, and says there were more', async () => {
        const many = await answered(copy, 'select n from generate_series(1, 5000000) as n');
        expect(many.rows).toHaveLength(100);
        expect(many.found).toBe(101);
        const all = await answered(copy, 'select n from generate_series(1, 100) as n');
        expect(all.rows).toHaveLength(100);
        expect(all.found).toBe(100);
    });

    it('cuts a long value and each part of a long error, and never through a character', async () => {
        const [row] = (
            await answered(
                copy,
                "select repeat('x', 5000000), repeat('x', 100), repeat('x', 99) || '\u{1F4E6}'"
            )
        ).rows;
        expect(row).toEqual([
            { text: 'x'.repeat(LONGEST_VALUE), cut: true },
            { text: 'x'.repeat(LONGEST_VALUE), cut: false },
            { text: 'x'.repeat(LONGEST_VALUE - 1), cut: true },
        ]);
        const error = await refused(
            copy,
            "do $$ begin raise exception '%', repeat('m', 9000) using detail = repeat('d', 9000), hint = repeat('h', 9000); end $$"
        );
        expect(error).toMatchObject({
            code: 'P0001',
            message: { text: 'm'.repeat(LONGEST_PART), cut: true },
            detail: { text: 'd'.repeat(LONGEST_PART), cut: true },
            hint: { text: 'h'.repeat(LONGEST_PART), cut: true },
        });
    });

    it('holds a whole answer to its limit, however many values it has', async () => {
        const columns = (value: string) => `select ${Array(1600).fill(value).join()}`;
        for (const value of ["repeat('x', 100)", 'null']) {
            const answer = await answered(
                copy,
                `${columns(value)} from generate_series(1, 100) as n`
            );
            expect(answer.cut, value).toBe(true);
            expect(answer.found).toBe(100);
            const size = answer.rows
                .flat()
                .reduce((sum, each) => sum + 1 + (each?.text.length ?? 0), 0);
            // Values past the limit in its last row are empty, so the row keeps its columns.
            expect(size).toBeLessThanOrEqual(LONGEST_ANSWER + 1600);
            expect(answer.rows.length).toBeGreaterThan(0);
        }
    });

    it.each([
        [
            "insert into reservations (merchant_id, sku, order_id, quantity, reason) values ('acme', 'DEMO-1', 'mine', -1, 'order_placed')",
            { changed: 1, found: 0 },
        ],
        ['select 1 where false', { columns: [{ name: '?column?', number: true }], found: 0 }],
        ['create temp table mine as select n from generate_series(1, 3) as n', { found: 0 }],
        ["set work_mem = '2MB'", { found: 0 }],
        ['begin', { found: 0, leftOpen: true }],
        ['', { found: 0 }],
        ['-- only a comment', { found: 0 }],
    ])('says what "%s" did', async (text, says) => {
        const { kind, ms, rows, ...rest } = await answered(copy, text);
        expect(rest).toEqual({ cut: false, leftOpen: false, ...says });
        expect([kind, rows]).toEqual(['answered', []]);
        expect(ms).toBeGreaterThan(0);
    });

    it.each([
        ['two statements', 'select 1; select 2', '42601'],
        ['a refusal', 'delete from reservations', '42501'],
        ['an error inside a transaction it opened', 'do $$ begin perform 1/0; end $$', '22012'],
    ])("gives Postgres's own code for %s", async (_, text, code) => {
        expect(await refused(copy, text)).toMatchObject({ code, leftOpen: false });
    });

    it('gives an error raised only as the statement commits', async () => {
        await answered(copy, 'create temp table late (n int unique deferrable initially deferred)');
        expect(await refused(copy, 'insert into late values (1), (1)')).toMatchObject({
            code: '23505',
        });
    });

    it.each([
        'reset role',
        'set session authorization reservations_app',
        "set app.merchant_id = 'globex'",
        'begin',
        'select 1/0',
        'set search_path = pg_temp',
        'set default_transaction_read_only = on',
    ])('starts the next query as the page chose, after "%s"', async (text) => {
        await run(copy, text);
        expect(
            texts(
                await answered(
                    copy,
                    "select session_user, current_user, current_setting('app.merchant_id')"
                )
            )
        ).toEqual([['postgres', 'reservations_app', 'acme']]);
    });

    it.each([
        [
            'never came, as the database broke',
            [
                'create function pg_temp.f(int) returns int language plpgsql as $$ begin return pg_temp.f($1 + 1); end $$',
            ],
            'select pg_temp.f(1)',
        ],
        ['lost its rows', ["set client_encoding = 'LATIN1'"], 'select chr(233)'],
        [
            'lost its column names',
            ['create temp view named as select 1 as "名"', "set client_encoding = 'LATIN1'"],
            'select * from named',
        ],
    ])('says the copy failed when an answer %s, and answers the next', async (_, first, broken) => {
        for (const text of first) await run(copy, text);
        expect(await run(copy, broken)).toMatchObject({ kind: 'ended', by: 'failed' });
        expect(copy.state()).toBe('none');
        expect(texts(await answered(copy, 'select 1'))).toEqual([['1']]);
    });

    it('gives an error for an encoding the page leaves out, and answers the next', async () => {
        expect(await refused(copy, "set client_encoding = 'SJIS'")).toMatchObject({
            code: '58P01',
        });
        expect(texts(await answered(copy, 'select 1'))).toEqual([['1']]);
    });

    it('undoes a transaction left open by one query and failed by the next', async () => {
        await run(copy, 'begin');
        await refused(copy, 'select 1/0');
        expect(texts(await answered(copy, 'select 1'))).toEqual([['1']]);
    });

    it('leaves the live store its rules when a statement turns them off', async () => {
        await answered(
            copy,
            'do $$ begin reset role; alter table reservations disable trigger user; delete from reservations; update stock set physical = 999; end $$'
        );
        expect(texts(await answered(copy, 'select count(*) from reservations'))).toEqual([['0']]);

        const order = (orderId: string) =>
            demo.store.placeOrder(
                { merchantId: 'acme', sku: 'DEMO-SCARCE', orderId, quantity: 1 },
                strict
            );
        expect(await order('first')).toMatchObject({ result: { ok: true } });
        expect(await order('second')).toMatchObject({
            result: { ok: false, rejection: { kind: 'insufficient_salable', available: 0 } },
        });
        await expect(demo.owner.query('update reservations set quantity = -99')).rejects.toThrow(
            /append only/
        );
    });

    it('sends nothing when a statement has broken what readies the next, and starts afresh', async () => {
        await answered(
            copy,
            'do $$ begin reset role; alter role reservations_app rename to gone; end $$'
        );
        expect(await copy.ready(APP_ROLE, 'acme')).toBe('failed');
        expect(copy.state()).toBe('none');
        expect(texts(await answered(copy, 'select current_user'))).toEqual([['reservations_app']]);
    });

    it("gives a reset copy the live store's own data and rules", async () => {
        const count = 'select count(*) from reservations';
        const before = texts(await answered(copy, count));
        await answered(
            copy,
            'do $$ begin reset role; alter table reservations disable trigger user; delete from reservations; end $$'
        );
        copy.end();
        expect(copy.state()).toBe('none');
        expect(texts(await answered(copy, count))).toEqual(before);
        expect(
            await refused(copy, 'do $$ begin reset role; delete from reservations; end $$')
        ).toMatchObject({ code: 'P0001' });
    });
});

describe('a store on a copy', () => {
    it('sells the last item once', async () => {
        const fresh = await bootDemoDatabase(await readDatabaseFiles());
        const db = await PGlite.create({ ...fresh.files, loadDataDir: await fresh.archive() });
        const store = createStore(createPglitePool(db, APP_ROLE), 'row_lock');
        const order = (orderId: string) =>
            store.placeOrder(
                { merchantId: 'acme', sku: 'DEMO-SCARCE', orderId, quantity: 1 },
                strict
            );
        expect(await order('first')).toMatchObject({ result: { ok: true } });
        expect(await order('second')).toMatchObject({
            result: { ok: false, rejection: { kind: 'insufficient_salable', available: 0 } },
        });
    }, 60_000);

    it('is taken between transactions, never inside one', async () => {
        const connection = await demo.app.connect();
        let taken = false;
        const archive = demo.archive().then((blob) => {
            taken = true;
            return blob;
        });
        await connection.query('begin');
        await connection.query('select 1');
        expect(taken).toBe(false);
        await connection.query('commit');
        connection.release();
        expect((await archive).size).toBeGreaterThan(0);
    });
});

describe('ending the copy', () => {
    /** A worker that answers only when it is told to. */
    const handWorker = () => {
        const asks: Ask['ask'][] = [];
        const worker: CopyWorker = {
            postMessage: ({ ask }) => {
                asks.push(ask);
            },
            terminate: vi.fn(),
            onmessage: null,
            onerror: null,
        };
        return { worker, asks, reply: (data: Reply) => worker.onmessage?.({ data }) };
    };
    type Hand = ReturnType<typeof handWorker>;

    const answer = (name: string): Answered => ({
        kind: 'answered',
        ms: 1,
        columns: [{ name, number: false }],
        rows: [],
        found: 0,
        cut: false,
        leftOpen: false,
    });

    const setUp = (archive = () => Promise.resolve(new Blob())) => {
        const hands: Hand[] = [];
        const copy = createCopy({
            archive,
            files: demo.files,
            start: () => {
                const hand = handWorker();
                hands.push(hand);
                return hand.worker;
            },
        });
        /** Readies the copy, with its newest worker answering each ask as it comes. */
        const ready = async () => {
            const readied = copy.ready(APP_ROLE, 'acme');
            const said = vi.waitFor(() => {
                const hand = hands.at(-1);
                if (hand?.asks.at(-1) === 'open') hand.reply({ kind: 'opened' });
                expect(hand?.asks.at(-1)).toBe('ready');
                hand?.reply({ kind: 'readied' });
            });
            await said;
            return readied;
        };
        return { copy, hands, ready };
    };

    it('stops a query at its time, and never sooner for a copy that was slow to start', async () => {
        vi.useFakeTimers();
        const { copy, hands, ready } = setUp();
        const readied = copy.ready(APP_ROLE, 'acme');
        await vi.advanceTimersByTimeAsync(60_000);
        expect(copy.state()).toBe('starting');
        hands[0]?.reply({ kind: 'opened' });
        await vi.advanceTimersByTimeAsync(0);
        hands[0]?.reply({ kind: 'readied' });
        expect(await readied).toBeUndefined();

        const ran = copy.run('endless');
        await vi.advanceTimersByTimeAsync(LONGEST_RUN_MS - 1);
        expect(copy.state()).toBe('running');
        await vi.advanceTimersByTimeAsync(1);
        expect(await ran).toMatchObject({ kind: 'ended', by: 'time' });
        expect(hands[0]?.worker.terminate).toHaveBeenCalledOnce();
        expect(copy.state()).toBe('none');

        vi.useRealTimers();
        expect(await ready()).toBeUndefined();
        expect(hands).toHaveLength(2);
    });

    it('ignores an answer still on its way from a worker that was ended', async () => {
        const { copy, hands, ready } = setUp();
        await ready();
        const first = copy.run('one');
        copy.end();
        expect(await first).toMatchObject({ kind: 'ended', by: 'visitor' });
        await ready();
        const second = copy.run('two');
        hands[0]?.reply(answer('late'));
        hands[0]?.worker.onerror?.(undefined as never);
        hands[1]?.reply(answer('own'));
        expect(await second).toEqual(answer('own'));
        expect(copy.state()).toBe('ready');
    });

    it('starts no worker when it is stopped while the store is being saved', async () => {
        let save: (archive: Blob) => void = () => undefined;
        const { copy, hands } = setUp(
            () =>
                new Promise<Blob>((resolve) => {
                    save = resolve;
                })
        );
        const readied = copy.ready(APP_ROLE, 'acme');
        copy.end();
        expect(await readied).toBe('visitor');
        save(new Blob());
        await Promise.resolve();
        expect(hands).toEqual([]);
        expect(copy.state()).toBe('none');
    });

    it.each<[string, (hand: Hand) => void]>([
        ['its code does not arrive', ({ worker }) => worker.onerror?.(undefined as never)],
        ['the saved store does not open', ({ reply }) => reply({ kind: 'failed' })],
    ])('says it failed when %s, and starts another next time', async (_, fail) => {
        const { copy, hands, ready } = setUp();
        const readied = copy.ready(APP_ROLE, 'acme');
        await vi.waitFor(() => expect(hands).toHaveLength(1));
        const [hand] = hands;
        if (hand) fail(hand);
        expect(await readied).toBe('failed');
        expect(hand?.worker.terminate).toHaveBeenCalledOnce();
        expect(await ready()).toBeUndefined();
        expect(hands).toHaveLength(2);
    });

    it('says it failed when the store cannot be saved, or the browser starts no worker', async () => {
        const unsaved = setUp(() => Promise.reject(new Error('no room')));
        expect(await unsaved.copy.ready(APP_ROLE, 'acme')).toBe('failed');
        const copy = createCopy({
            archive: () => Promise.resolve(new Blob()),
            files: demo.files,
            start: () => {
                throw new Error('no workers here');
            },
        });
        expect(await copy.ready(APP_ROLE, 'acme')).toBe('failed');
        expect(copy.state()).toBe('none');
    });
});
