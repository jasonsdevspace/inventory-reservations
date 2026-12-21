import { randomBytes } from 'node:crypto';

import type { FastifyInstance } from 'fastify';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { createAppPool, createOwnerPool } from '../../postgres/pool/pool.js';
import {
    prepareDatabase,
    prewarmPool,
    resetDatabase,
    seedMerchant,
    seedStock,
} from '../../postgres/testkit/testkit.js';
import { parsePolicy } from '../policy/policy.js';
import {
    createServer,
    DEFAULT_RATE_LIMIT_PER_MINUTE,
    parseRateLimit,
    responseFor,
} from './server.js';

const sku = 'WIDGET-1';
const merchantId = 'acme-test';
const apiKey = 'key-acme-test';
const otherMerchantId = 'globex-test';
const otherApiKey = 'key-globex-test';
let owner: pg.Pool;
let pool: pg.Pool;
let app: FastifyInstance;

beforeAll(async () => {
    owner = createOwnerPool({ max: 5 });
    await prepareDatabase(owner);
    pool = createAppPool({ max: 20 });
    app = await createServer({
        pool,
        strategy: 'row_lock',
        policy: { kind: 'strict' },
        logLevel: false,
        // Every case in this file shares one key and one server, so the
        // default limit would eventually refuse the suite itself. The limit
        // has its own cases below, against servers of their own.
        rateLimitPerMinute: 100_000,
    });
    await app.ready();
});

afterAll(async () => {
    await app.close();
    await pool.end();
    await owner.end();
});

beforeEach(async () => {
    await resetDatabase(owner);
    await seedMerchant(owner, merchantId, apiKey);
    await seedMerchant(owner, otherMerchantId, otherApiKey);
    await seedStock(owner, merchantId, sku, 10);
    await seedStock(owner, otherMerchantId, sku, 99);
});

const place = (body: unknown, key?: string, auth = apiKey) =>
    app.inject({
        method: 'POST',
        url: '/orders',
        payload: body as object,
        headers: {
            'x-api-key': auth,
            ...(key !== undefined ? { 'idempotency-key': key } : {}),
        },
    });

const get = (url: string, auth = apiKey) =>
    app.inject({ method: 'GET', url, headers: { 'x-api-key': auth } });

const post = (url: string, payload: object, auth = apiKey, key?: string) =>
    app.inject({
        method: 'POST',
        url,
        payload,
        headers: {
            'x-api-key': auth,
            ...(key ? { 'idempotency-key': key } : {}),
        },
    });

describe('placing an order', () => {
    it('accepts a valid order and reports what it wrote', async () => {
        const response = await place({ sku, orderId: 'o-1', quantity: 3 });

        expect(response.statusCode).toBe(201);
        expect(response.json()).toEqual({
            entries: [{ sku, orderId: 'o-1', quantity: -3, reason: 'order_placed' }],
            physicalDelta: 0,
        });
    });

    it('refuses more than is salable with a conflict, not a bad request', async () => {
        const response = await place({ sku, orderId: 'o-1', quantity: 11 });

        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({
            error: { kind: 'insufficient_salable', requested: 11, available: 10 },
        });
    });

    it('reports an unknown sku as not found', async () => {
        const response = await get('/inventory/NOPE');
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: { kind: 'unknown_sku', sku: 'NOPE' } });
    });
});

describe('writing against a sku that does not exist', () => {
    it.each([
        ['placing', '/orders', { sku: 'NOPE', orderId: 'o-1', quantity: 1 }],
        ['shipping', '/orders/o-1/shipments', { sku: 'NOPE', quantity: 1 }],
        ['canceling', '/orders/o-1/cancellations', { sku: 'NOPE', quantity: 1 }],
    ])(
        'answers not found when %s, as a read does, rather than failing',
        async (_label, url, body) => {
            const response = await post(url, body);
            expect(response.statusCode).toBe(404);
            expect(response.json()).toEqual({ error: { kind: 'unknown_sku', sku: 'NOPE' } });
        }
    );

    it('does not keep the answer against an idempotency key', async () => {
        // Not found describes the catalog at that moment rather than an
        // outcome, so replaying it would refuse the order forever after the
        // SKU is created.
        const order = { sku: 'LATER', orderId: 'o-1', quantity: 1 };
        expect((await place(order, 'k-later')).statusCode).toBe(404);

        await seedStock(owner, merchantId, 'LATER', 5);
        const retry = await place(order, 'k-later');
        expect(retry.statusCode).toBe(201);
        expect(retry.headers['idempotency-replayed']).toBe('false');
    });
});

describe('limits on identifiers', () => {
    /*
     * An idempotency key long enough to exceed the btree entry limit used to
     * reach Postgres and come back as a 500. Identifiers are bounded at the
     * edge instead, where the answer can be a 400.
     */
    it('refuses an over long idempotency key rather than failing on the index', async () => {
        // Random rather than repeated, because Postgres compresses index entries
        // and a repeated character would fit under the limit it is meant to hit.
        const key = randomBytes(1600).toString('hex');
        const response = await place({ sku, orderId: 'o-1', quantity: 1 }, key);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: { kind: 'bad_request' } });
    });

    it('accepts a key at the limit', async () => {
        const response = await place({ sku, orderId: 'o-1', quantity: 1 }, 'k'.repeat(255));
        expect(response.statusCode).toBe(201);
    });

    it('refuses a key that is present but empty', async () => {
        const response = await place({ sku, orderId: 'o-1', quantity: 1 }, '');
        expect(response.statusCode).toBe(400);
    });

    it('can ship an order whose id is at the limit', async () => {
        // The order id travels in the shipment path, so it is bounded to what
        // a path parameter accepts. Anything longer could be placed and then
        // never shipped or canceled.
        const orderId = 'o'.repeat(100);
        expect((await place({ sku, orderId, quantity: 1 })).statusCode).toBe(201);
        expect((await post(`/orders/${orderId}/shipments`, { sku, quantity: 1 })).statusCode).toBe(
            201
        );
    });
});

describe('reading inventory', () => {
    it('derives salable quantity from stock and the ledger', async () => {
        await place({ sku, orderId: 'o-1', quantity: 3 });
        const response = await get(`/inventory/${sku}`);

        expect(response.json()).toEqual({ sku, onHand: 10, reserved: 3, held: 0, available: 7 });
    });
});

describe('shipping and canceling', () => {
    it('ships against an order and leaves salable quantity alone', async () => {
        await place({ sku, orderId: 'o-1', quantity: 3 });
        const ship = await post('/orders/o-1/shipments', { sku, quantity: 3 });

        expect(ship.statusCode).toBe(201);
        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toEqual({ sku, onHand: 7, reserved: 0, held: 0, available: 7 });
    });

    it('cancels and returns the stock to the shelf', async () => {
        await place({ sku, orderId: 'o-1', quantity: 3 });
        await post('/orders/o-1/cancellations', { sku, quantity: 3 });

        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toEqual({ sku, onHand: 10, reserved: 0, held: 0, available: 10 });
    });

    it('refuses to ship more than the order has outstanding', async () => {
        await place({ sku, orderId: 'o-1', quantity: 2 });
        const ship = await post('/orders/o-1/shipments', { sku, quantity: 5 });

        expect(ship.statusCode).toBe(409);
        expect(ship.json<{ error: { kind: string } }>().error.kind).toBe('exceeds_commitment');
    });
});

describe('idempotency over HTTP', () => {
    const order = { sku, orderId: 'o-1', quantity: 3 };

    it('marks a fresh result as not replayed', async () => {
        const response = await place(order, 'k-1');
        expect(response.statusCode).toBe(201);
        expect(response.headers['idempotency-replayed']).toBe('false');
    });

    it('replays the first answer and places only one order', async () => {
        await place(order, 'k-1');
        const second = await place(order, 'k-1');

        // The first answer, status included. The header is what says it is
        // a replay, so the status does not have to say it a second time.
        expect(second.statusCode).toBe(201);
        expect(second.headers['idempotency-replayed']).toBe('true');

        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toMatchObject({ reserved: 3 });
    });

    it('refuses a key reused with different arguments', async () => {
        await place(order, 'k-1');
        const reused = await place({ ...order, quantity: 5 }, 'k-1');

        expect(reused.statusCode).toBe(422);
        expect(reused.json()).toEqual({ error: { kind: 'key_reused' } });
    });

    it('scopes keys per endpoint, so the same key on another operation is a different key', async () => {
        await place(order, 'shared');
        const ship = await post('/orders/o-1/shipments', { sku, quantity: 3 }, apiKey, 'shared');

        expect(ship.statusCode).toBe(201);
        expect(ship.headers['idempotency-replayed']).toBe('false');
    });

    it('places one order when a client retries into its own in-flight request', async () => {
        await prewarmPool(pool, 6);
        const responses = await Promise.all(Array.from({ length: 6 }, () => place(order, 'k-1')));

        const fresh = responses.filter(
            (response) => response.headers['idempotency-replayed'] === 'false'
        );
        expect(fresh).toHaveLength(1);
        expect(fresh[0]?.statusCode).toBe(201);
        responses
            .filter((response) => response.headers['idempotency-replayed'] !== 'false')
            .forEach((response) => {
                expect([201, 409]).toContain(response.statusCode);
            });

        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toMatchObject({ reserved: 3 });
    });
});

describe('probes', () => {
    /*
     * Liveness and readiness answer different questions. Conflating them means
     * a database outage either restart loops every healthy instance or leaves
     * them all accepting requests they cannot serve.
     */
    it('answers liveness without a key', async () => {
        const response = await app.inject({ method: 'GET', url: '/health' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status: 'ok' });
    });

    it.each(['/health?probe=1', '/ready?ts=123'])(
        'answers %s without a key, query string and all',
        async (url) => {
            // Load balancers and uptime checks append query strings. Matching
            // the raw URL made the probe demand a key, and an orchestrator
            // would decide the instance never became ready.
            const response = await app.inject({ method: 'GET', url });
            expect(response.statusCode).toBe(200);
        }
    );

    it('answers readiness without a key', async () => {
        const response = await app.inject({ method: 'GET', url: '/ready' });
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({ status: 'ready' });
    });

    it('reports not ready when the database is unreachable', async () => {
        const dead = createAppPool({
            connectionString: 'postgres://nobody:nobody@127.0.0.1:1/none',
            connectionTimeoutMillis: 500,
        });
        const unreachable = await createServer({
            pool: dead,
            strategy: 'row_lock',
            policy: { kind: 'strict' },
            logLevel: false,
        });
        await unreachable.ready();

        // Alive, because restarting would not help. Not ready, because
        // sending it traffic would not help either.
        expect((await unreachable.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
        const readiness = await unreachable.inject({ method: 'GET', url: '/ready' });
        expect(readiness.statusCode).toBe(503);
        expect(readiness.json()).toEqual({ status: 'not_ready' });

        await unreachable.close();
        await dead.end();
    });

    it('reports not ready promptly when the database stops answering', async () => {
        // Packets to this address go nowhere, so nothing refuses the
        // connection. Without a deadline the probe waited as long as the
        // database did, which for a stalled server is forever.
        const stalled = createAppPool({
            connectionString: 'postgres://nobody:nobody@192.0.2.1:5432/none',
        });
        const server = await createServer({
            pool: stalled,
            strategy: 'row_lock',
            policy: { kind: 'strict' },
            logLevel: false,
        });
        await server.ready();
        const started = Date.now();

        const readiness = await server.inject({ method: 'GET', url: '/ready' });

        expect(readiness.statusCode).toBe(503);
        expect(Date.now() - started).toBeLessThan(2_000);
        await server.close();
        await stalled.end();
    }, 10_000);

    it('returns a request identifier a caller can quote', async () => {
        const response = await get(`/inventory/${sku}`);
        expect(response.headers['x-request-id']).toBeTruthy();
    });
});

describe('a route that does not exist', () => {
    it('answers in the same shape as every other error', async () => {
        const response = await get('/nope');
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: { kind: 'not_found' } });
    });

    it('still asks for a key first, so routes are not discoverable without one', async () => {
        const response = await app.inject({ method: 'GET', url: '/nope' });
        expect(response.statusCode).toBe(401);
    });
});

describe('tenancy', () => {
    it('refuses a request with no key', async () => {
        const response = await app.inject({ method: 'GET', url: `/inventory/${sku}` });
        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({ error: { kind: 'missing_api_key' } });
    });

    it('gives the same answer for an unknown key as for a missing one', async () => {
        const missing = await app.inject({ method: 'GET', url: `/inventory/${sku}` });
        const wrong = await get(`/inventory/${sku}`, 'not-a-real-key');

        expect(wrong.statusCode).toBe(missing.statusCode);
        expect(wrong.json()).toEqual(missing.json());
    });

    it('shows each merchant its own quantity for the same SKU', async () => {
        expect((await get(`/inventory/${sku}`)).json()).toMatchObject({ onHand: 10 });
        expect((await get(`/inventory/${sku}`, otherApiKey)).json()).toMatchObject({
            onHand: 99,
        });
    });

    it('keeps one merchant order from touching another merchant stock', async () => {
        await place({ sku, orderId: 'o-1', quantity: 4 });

        expect((await get(`/inventory/${sku}`)).json()).toMatchObject({
            reserved: 4,
            available: 6,
        });
        expect((await get(`/inventory/${sku}`, otherApiKey)).json()).toMatchObject({
            reserved: 0,
            available: 99,
        });
    });

    it('refuses a merchant shipping against an order it does not own', async () => {
        await place({ sku, orderId: 'o-1', quantity: 4 });
        const ship = await post('/orders/o-1/shipments', { sku, quantity: 4 }, otherApiKey);

        expect(ship.statusCode).toBe(409);
        expect(ship.json<{ error: { kind: string } }>().error.kind).toBe('exceeds_commitment');
    });

    it('scopes idempotency keys per merchant', async () => {
        const first = await place({ sku, orderId: 'o-1', quantity: 1 }, 'shared-key');
        const second = await place({ sku, orderId: 'o-1', quantity: 1 }, 'shared-key', otherApiKey);

        expect(first.statusCode).toBe(201);
        // Same key, different merchant, so it is a different key and the order
        // is placed rather than replayed.
        expect(second.statusCode).toBe(201);
        expect(second.headers['idempotency-replayed']).toBe('false');
    });
});

describe('policy configuration', () => {
    it.each([
        ['strict', { kind: 'strict' }],
        ['threshold:2', { kind: 'threshold', holdBack: 2 }],
        ['backorder:5', { kind: 'backorder', limit: 5 }],
        [undefined, { kind: 'strict' }],
    ])('parses %s', (raw, expected) => {
        expect(parsePolicy(raw)).toEqual(expected);
    });

    it.each(['threshold', 'threshold:-1', 'threshold:1.5', 'nonsense:1'])(
        'refuses %s rather than guessing',
        (raw) => {
            expect(() => parsePolicy(raw)).toThrow();
        }
    );
});

describe('contention', () => {
    /*
     * Heavy serialization conflict is a capacity condition, not a client
     * mistake. CI found this the hard way: five concurrent cancellations under
     * the serializable strategy exhausted the retry budget and the raw
     * Postgres error escaped, which would have reached a caller as a 500
     * carrying the name of a database source file.
     *
     * Tested through the mapping rather than by manufacturing real contention,
     * which cannot be made deterministic.
     */
    it('answers 503 with Retry-After rather than leaking a driver error', () => {
        const response = responseFor({ kind: 'contention' }, 201);

        expect(response.status).toBe(503);
        expect(response.retryAfterSeconds).toBe(1);
        expect(response.body).toEqual({ error: { kind: 'contention' } });
        expect(JSON.stringify(response.body)).not.toMatch(/predicate|serialize|postgres/i);
    });

    it('still reports a fresh success as created', () => {
        const response = responseFor(
            { kind: 'applied', result: { ok: true, entries: [], physicalDelta: 0 } },
            201
        );
        expect(response.status).toBe(201);
        expect(response.retryAfterSeconds).toBeUndefined();
    });
});

describe('rate limiting', () => {
    const limited = (max: number, target = pool) =>
        createServer({
            pool: target,
            strategy: 'row_lock',
            policy: { kind: 'strict' },
            logLevel: false,
            rateLimitPerMinute: max,
        });
    const read = (server: FastifyInstance, auth?: string) =>
        server.inject({
            method: 'GET',
            url: `/inventory/${sku}`,
            headers: auth === undefined ? {} : { 'x-api-key': auth },
        });

    it('refuses a key past its limit, in the usual error shape', async () => {
        const server = await limited(2);
        expect((await read(server, apiKey)).statusCode).toBe(200);
        expect((await read(server, apiKey)).statusCode).toBe(200);

        const refused = await read(server, apiKey);
        expect(refused.statusCode).toBe(429);
        expect(refused.json()).toEqual({ error: { kind: 'rate_limited' } });
        expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
        expect(refused.headers['x-request-id']).toBeTruthy();
        await server.close();
    });

    it('counts each key separately', async () => {
        const server = await limited(1);
        expect((await read(server, apiKey)).statusCode).toBe(200);
        expect((await read(server, apiKey)).statusCode).toBe(429);
        expect((await read(server, otherApiKey)).statusCode).not.toBe(429);
        await server.close();
    });

    it('limits requests with no key by address', async () => {
        const server = await limited(1);
        expect((await read(server)).statusCode).toBe(401);
        expect((await read(server)).statusCode).toBe(429);
        await server.close();
    });

    it('never limits the probes', async () => {
        const server = await limited(1);
        for (let i = 0; i < 3; i++) {
            expect((await server.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200);
            expect((await server.inject({ method: 'GET', url: '/ready' })).statusCode).toBe(200);
        }
        await server.close();
    });

    it('refuses before the key is looked up, so a flood never reaches the database', async () => {
        // With the database unreachable, any request that gets as far as
        // resolving its key fails with a 500. The refused one never gets there.
        const dead = createAppPool({
            connectionString: 'postgres://nobody:nobody@127.0.0.1:1/none',
            connectionTimeoutMillis: 500,
        });
        const server = await limited(1, dead);
        expect((await read(server, 'invented-key')).statusCode).toBe(500);
        expect((await read(server, 'invented-key')).statusCode).toBe(429);
        await server.close();
        await dead.end();
    });

    it('reads its configuration strictly', () => {
        expect(parseRateLimit(undefined)).toBe(DEFAULT_RATE_LIMIT_PER_MINUTE);
        expect(parseRateLimit('')).toBe(DEFAULT_RATE_LIMIT_PER_MINUTE);
        expect(parseRateLimit('120')).toBe(120);
        for (const raw of ['0', '-5', '1.5', 'lots', '60/min']) {
            expect(() => parseRateLimit(raw)).toThrow(/positive integer/);
        }
    });
});

describe('checkout holds', () => {
    const hold = (quantity = 3, holdId = 'h-1', key?: string) =>
        post('/holds', { sku, holdId, quantity }, apiKey, key);

    /** A hold placed long enough ago that it has already expired. */
    const expiredHold = async (holdId = 'h-1', quantity = 3) => {
        await owner.query(
            `insert into reservations
                 (merchant_id, sku, hold_id, quantity, reason, expires_at, created_at)
             values ($1, $2, $3, $4, 'hold_placed',
                     now() - interval '1 minute', now() - interval '16 minutes')`,
            [merchantId, sku, holdId, -quantity]
        );
    };

    it('sets stock aside and reports it apart from orders', async () => {
        const response = await hold(3);
        expect(response.statusCode).toBe(201);
        expect(response.json()).toMatchObject({
            entries: [{ holdId: 'h-1', quantity: -3, reason: 'hold_placed' }],
        });

        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toEqual({ sku, onHand: 10, reserved: 0, held: 3, available: 7 });
    });

    it("expires after the merchant's hold lifetime", async () => {
        await owner.query('update merchants set hold_lifetime_seconds = 120 where id = $1', [
            merchantId,
        ]);
        const response = await hold(1);
        const [placed] = response.json<{ entries: { at: string; expiresAt: string }[] }>().entries;
        expect(Date.parse(placed?.expiresAt ?? '') - Date.parse(placed?.at ?? '')).toBe(120_000);
    });

    it('converts into an order, which then shows as reserved', async () => {
        await hold(3);
        const response = await post('/holds/h-1/conversions', { sku, orderId: 'o-1' });
        expect(response.statusCode).toBe(201);

        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toEqual({ sku, onHand: 10, reserved: 3, held: 0, available: 7 });
    });

    it('converts once, even when the client retries with the same key', async () => {
        await hold(3);
        const first = await post(
            '/holds/h-1/conversions',
            { sku, orderId: 'o-1' },
            apiKey,
            'pay-1'
        );
        const retry = await post(
            '/holds/h-1/conversions',
            { sku, orderId: 'o-1' },
            apiKey,
            'pay-1'
        );

        expect(first.headers['idempotency-replayed']).toBe('false');
        expect(retry.headers['idempotency-replayed']).toBe('true');
        expect(retry.json()).toEqual(first.json());
        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toMatchObject({ reserved: 3 });
    });

    it('answers an expired hold with 410 and what is available instead', async () => {
        await expiredHold('h-1', 3);
        const response = await post('/holds/h-1/conversions', { sku, orderId: 'o-1' });
        expect(response.statusCode).toBe(410);
        expect(response.json()).toMatchObject({
            error: { kind: 'hold_expired', holdId: 'h-1', available: 10 },
        });
    });

    it('stops counting an expired hold before the cleanup job has run', async () => {
        await expiredHold('h-1', 3);
        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toEqual({ sku, onHand: 10, reserved: 0, held: 0, available: 10 });
    });

    it('answers a hold that was never placed with 404', async () => {
        const response = await post('/holds/h-9/conversions', { sku, orderId: 'o-1' });
        expect(response.statusCode).toBe(404);
        expect(response.json()).toEqual({ error: { kind: 'unknown_hold', holdId: 'h-9' } });
    });

    it('refuses a reused hold id with a conflict', async () => {
        await hold(1);
        await post('/holds/h-1/releases', { sku });
        const response = await hold(1);
        expect(response.statusCode).toBe(409);
        expect(response.json()).toEqual({ error: { kind: 'hold_exists', holdId: 'h-1' } });
    });

    it('extends an active hold to a later expiry', async () => {
        const placed = await hold(2);
        const response = await post('/holds/h-1/extensions', { sku });
        expect(response.statusCode).toBe(201);

        const before =
            placed.json<{ entries: { expiresAt: string }[] }>().entries[0]?.expiresAt ?? '';
        const renewed = response.json<{ entries: { reason: string; expiresAt?: string }[] }>()
            .entries;
        expect(renewed.map((entry) => entry.reason)).toEqual(['hold_renewed', 'hold_placed']);
        expect(Date.parse(renewed[1]?.expiresAt ?? '')).toBeGreaterThan(Date.parse(before));
    });

    it('releases a hold early and returns the stock', async () => {
        await hold(3);
        const response = await post('/holds/h-1/releases', { sku });
        expect(response.statusCode).toBe(201);

        const inventory = await get(`/inventory/${sku}`);
        expect(inventory.json()).toMatchObject({ held: 0, available: 10 });
    });

    it('keeps one merchant from acting on another merchant hold', async () => {
        await hold(3);
        const response = await post('/holds/h-1/conversions', { sku, orderId: 'o-1' }, otherApiKey);
        expect(response.statusCode).toBe(404);
    });
});

/** A route that takes an id, and what a request to it needs. A new one is added to a list below. */
interface Route {
    readonly name: string;
    /** The path, with the id already written as a path holds it. */
    readonly path: (id: string) => string;
    readonly body?: readonly ('sku' | 'orderId' | 'holdId' | 'quantity')[];
    /** The routes called first, so this one has an order or a hold to act on. */
    readonly after?: readonly Route[];
    /** The name its idempotency keys are kept under. */
    readonly endpoint?: string;
    /** The ids the ledger holds once it has answered. */
    readonly keeps?: readonly ('order_id' | 'hold_id')[];
    readonly physicalDelta?: number;
}

const placing: Route = {
    name: 'POST /orders',
    path: () => '/orders',
    body: ['sku', 'orderId', 'quantity'],
    endpoint: 'place',
    keeps: ['order_id'],
};
const holding: Route = {
    name: 'POST /holds',
    path: () => '/holds',
    body: ['sku', 'holdId', 'quantity'],
    endpoint: 'hold',
    keeps: ['hold_id'],
};
const writing: readonly Route[] = [
    placing,
    {
        name: 'POST /orders/:orderId/shipments',
        path: (id) => `/orders/${id}/shipments`,
        body: ['sku', 'quantity'],
        after: [placing],
        endpoint: 'ship',
        keeps: ['order_id'],
        physicalDelta: -1,
    },
    {
        name: 'POST /orders/:orderId/cancellations',
        path: (id) => `/orders/${id}/cancellations`,
        body: ['sku', 'quantity'],
        after: [placing],
        endpoint: 'cancel',
        keeps: ['order_id'],
    },
    holding,
    {
        name: 'POST /holds/:holdId/extensions',
        path: (id) => `/holds/${id}/extensions`,
        body: ['sku'],
        after: [holding],
        endpoint: 'extend',
        keeps: ['hold_id'],
    },
    {
        name: 'POST /holds/:holdId/conversions',
        path: (id) => `/holds/${id}/conversions`,
        body: ['sku', 'orderId'],
        after: [holding],
        endpoint: 'convert',
        keeps: ['order_id', 'hold_id'],
    },
    {
        name: 'POST /holds/:holdId/releases',
        path: (id) => `/holds/${id}/releases`,
        body: ['sku'],
        after: [holding],
        endpoint: 'release',
        keeps: ['hold_id'],
    },
];
const reading: Route = { name: 'GET /inventory/:sku', path: (id) => `/inventory/${id}` };
const routes: readonly Route[] = [reading, ...writing];

interface Sent {
    readonly auth?: string;
    readonly key?: string;
    /** The id in the path, where it is not the text as a client would encode it. */
    readonly inPath?: string;
    /** Fields that take the place of the body's own. */
    readonly body?: Record<string, unknown>;
}

/** Calls a route with one text as every id it takes, and in a query string, which none reads. */
const send = (route: Route, text: string, { auth = apiKey, key, inPath, body }: Sent = {}) => {
    const id = inPath ?? encodeURIComponent(text);
    const fields = route.body?.map((field): [string, unknown] => [
        field,
        field === 'quantity' ? 1 : text,
    ]);
    return app.inject({
        method: fields ? 'POST' : 'GET',
        url: `${route.path(id)}?sku=${encodeURIComponent(text)}`,
        headers: { 'x-api-key': auth, ...(key !== undefined && { 'idempotency-key': key }) },
        ...(fields && { payload: { ...Object.fromEntries(fields), ...body } }),
    });
};

/** Makes the order or the hold a route acts on. */
const prepare = async (route: Route, text: string) => {
    for (const earlier of route.after ?? []) {
        expect((await send(earlier, text)).statusCode).toBe(201);
    }
};

type Row = Record<string, unknown>;

/** Every table and every row, read as the owner, whom the policies do not narrow. */
const database = async () => {
    const { rows } = await owner.query<{ name: string }>(
        `select tablename as name from pg_tables where schemaname = 'public' order by tablename`
    );
    const tables: Record<string, Row[]> = {};
    for (const { name } of rows) {
        const found = await owner.query<{ row: Row }>(
            `select to_jsonb(t) as row from "${name}" t order by to_jsonb(t)::text`
        );
        tables[name] = found.rows.map(({ row }) => row);
    }
    return tables;
};

/** The rows one merchant has in each table, or with `false` the rows it does not. */
const rowsOf = (tables: Record<string, Row[]>, own: boolean) =>
    Object.fromEntries(
        Object.entries(tables).map(([name, rows]) => [
            name,
            rows.filter((row) => ((row['merchant_id'] ?? row['id']) === merchantId) === own),
        ])
    );

/** Sends one text everywhere a route takes one, and finds it kept as it was sent. */
const expectKept = async (route: Route, text: string) => {
    // Not the amount the other product has, so an answer about the wrong one shows.
    await seedStock(owner, merchantId, text, 7);
    const before = await database();
    await prepare(route, text);
    const response = await send(route, text, { key: text });

    const after = await database();
    expect(Object.keys(after)).toEqual(Object.keys(before));
    expect(rowsOf(after, false)).toEqual(rowsOf(before, false));

    const own = rowsOf(after, true);
    expect(own['merchants']).toEqual(rowsOf(before, true)['merchants']);
    const physical = new Map(own['stock']?.map((row) => [row['sku'], row['physical']]));
    expect(physical).toEqual(
        new Map([
            [sku, 10],
            [text, 7 + (route.physicalDelta ?? 0)],
        ])
    );

    if (!route.body) {
        expect(response.statusCode).toBe(200);
        expect(response.json()).toEqual({
            sku: text,
            onHand: 7,
            reserved: 0,
            held: 0,
            available: 7,
        });
        expect(after).toEqual(before);
        return;
    }
    expect(response.statusCode).toBe(201);
    const ledger = own['reservations'] ?? [];
    const kept = (column: string) => [
        ...new Set(ledger.map((row) => row[column]).filter((value) => value !== null)),
    ];
    expect(kept('sku')).toEqual([text]);
    expect(kept('order_id')).toEqual(route.keeps?.includes('order_id') ? [text] : []);
    expect(kept('hold_id')).toEqual(route.keeps?.includes('hold_id') ? [text] : []);
    expect(own['idempotency_keys']).toMatchObject([{ key: text, endpoint: route.endpoint }]);

    // A repeat looks the key up, which a first request never does.
    const repeat = await send(route, text, { key: text });
    expect(repeat.statusCode).toBe(201);
    expect(repeat.headers['idempotency-replayed']).toBe('true');
    expect(repeat.json()).toEqual(response.json());
    expect(await database()).toEqual(after);
};

/*
 * Each statement is a way out of a string, for a query that was built by writing the value into
 * its text. The service hands every value to Postgres apart from the query, so each one here is an
 * odd name for a product and nothing more.
 */
describe('SQL sent as a value', () => {
    const always = "no' or '1'='1";
    const statements = [
        ['drops a table', "x'; drop table reservations; --"],
        ['changes stock and commits', "x'; update stock set physical = 0; commit; --"],
        ['cuts off the rest of the query', "x' --"],
        ['is always true', always],
        ['adds rows from another table', "' union select id, 1 from merchants --"],
    ] as const;

    beforeEach(async () => {
        // Something of every kind for the other merchant to lose.
        const order = { sku, orderId: 'theirs', quantity: 1 };
        await place(order, 'theirs', otherApiKey);
        await post('/holds', { sku, holdId: 'theirs', quantity: 1 }, otherApiKey);
    });

    describe.each(routes)('to $name', (route) => {
        it.each(statements)('is kept as text when it %s', async (_label, text) => {
            await expectKept(route, text);
        });

        it('finds no product when it names none, though it is always true', async () => {
            const before = await database();
            const response = await send(route, always, { key: always });
            expect(response.statusCode).toBe(404);
            expect(response.json()).toEqual({ error: { kind: 'unknown_sku', sku: always } });
            expect(await database()).toEqual(before);
        });

        it.each(statements)('is an unknown API key when it %s', async (_label, text) => {
            const before = await database();
            const response = await send(route, sku, { auth: text });
            expect(response.statusCode).toBe(401);
            expect(response.json()).toEqual({ error: { kind: 'missing_api_key' } });
            expect(await database()).toEqual(before);
        });
    });
});

describe('a body of the wrong shape', () => {
    const cases = writing.flatMap((route) => {
        const wrong: [string, Record<string, unknown>][] = [
            ['a field it does not know', { extra: true }],
        ];
        for (const field of route.body ?? []) {
            wrong.push(
                [`no ${field}`, { [field]: undefined }],
                [`an object for ${field}`, { [field]: {} }],
                [`null for ${field}`, { [field]: null }],
                ...(field === 'quantity'
                    ? ([
                          ['a word for quantity', { quantity: 'two' }],
                          ['a quantity of zero', { quantity: 0 }],
                          ['a fractional quantity', { quantity: 1.5 }],
                      ] satisfies [string, Row][])
                    : ([
                          [`an empty ${field}`, { [field]: '' }],
                          [`${field} past its length`, { [field]: 'x'.repeat(101) }],
                      ] satisfies [string, Row][]))
            );
        }
        return wrong.map(([label, body]) => ({ name: route.name, label, route, body }));
    });

    it.each(cases)(
        'is refused by $name with $label, and writes nothing',
        async ({ route, body }) => {
            await prepare(route, sku);
            const before = await database();
            const response = await send(route, sku, { key: 'k-1', body });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: { kind: 'bad_request' } });
            expect(await database()).toEqual(before);
        }
    );
});

describe.each(writing)('the idempotency key of $name', (route) => {
    it.each([
        ['empty', ''],
        ['past its length', 'k'.repeat(256)],
    ])('is refused when it is %s, and nothing is written', async (_label, key) => {
        await prepare(route, sku);
        const before = await database();
        const response = await send(route, sku, { key });
        expect(response.statusCode).toBe(400);
        expect(response.json()).toEqual({ error: { kind: 'bad_request' } });
        expect(await database()).toEqual(before);
    });
});

/*
 * Postgres keeps no NUL, and half of a surrogate pair would be stored as another character, so an
 * id with either is refused. An emoji is a whole pair, and is kept.
 */
describe('an unusual character in an id', () => {
    const inBodies = writing.flatMap((route) =>
        (route.body ?? [])
            .filter((field) => field !== 'quantity')
            .flatMap((field) =>
                [
                    ['a NUL', 'a\u0000b'],
                    ['the first half of a pair', 'a\ud83db'],
                    ['the second half of a pair', 'a\udce6b'],
                ].map(([label, text]) => ({ name: route.name, field, label, route, text }))
            )
    );

    it.each(inBodies)(
        'is refused by $name with $label in $field, and writes nothing',
        async ({ route, field, text }) => {
            await prepare(route, sku);
            const before = await database();
            const response = await send(route, sku, { key: 'k-1', body: { [field]: text } });
            expect(response.statusCode).toBe(400);
            expect(response.json()).toEqual({ error: { kind: 'bad_request' } });
            expect(await database()).toEqual(before);
        }
    );

    describe.each(routes.filter((route) => route.path('') !== route.path('x')))(
        'in the path of $name',
        (route) => {
            it.each([
                ['nothing', '', 400],
                ['a NUL', 'a%00b', 400],
                ['the first half of a pair', 'a%ED%A0%BDb', 400],
                ['the second half of a pair', 'a%ED%B3%A6b', 400],
                ['more than a path can carry', 'x'.repeat(101), 414],
            ])('is refused with %s, and writes nothing', async (_label, inPath, status) => {
                const before = await database();
                const response = await send(route, sku, { key: 'k-1', inPath });
                expect(response.statusCode).toBe(status);
                expect(await database()).toEqual(before);
            });

            it('is not looked at before the API key', async () => {
                const response = await send(route, sku, { auth: 'unknown', inPath: 'a%00b' });
                expect(response.statusCode).toBe(401);
            });
        }
    );

    it.each(routes)('is kept by $name when it is an emoji', async (route) => {
        await expectKept(route, '📦-1');
    });
});
