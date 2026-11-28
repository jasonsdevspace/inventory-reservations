import pg from 'pg';
import { describe, expect, it } from 'vitest';

import { type Connection, type ConnectionPool, reusableAfter, withTenant } from './connection.js';

/*
 * Whether a connection survives an error is decided by the error's shape
 * rather than the driver's class, so the same rule holds for every driver.
 * These pin it against the errors the `pg` driver really produces.
 */
describe('reusableAfter', () => {
    it('keeps a connection after an error Postgres reported', () => {
        const reported = Object.assign(new pg.DatabaseError('duplicate key', 0, 'error'), {
            severity: 'ERROR',
            code: '23505',
        });
        expect(reusableAfter(reported)).toBe(true);
    });

    it('discards it after an error Postgres reported as it closed the session', () => {
        const ending = Object.assign(new pg.DatabaseError('terminating connection', 0, 'error'), {
            severity: 'FATAL',
            code: '57P01',
        });
        expect(reusableAfter(ending)).toBe(false);
    });

    it('discards it after a socket error, even one whose code looks like a SQLSTATE', () => {
        const socket = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
        expect(reusableAfter(socket)).toBe(false);
    });

    it('discards it after a client side timeout', () => {
        expect(reusableAfter(new Error('Query read timeout'))).toBe(false);
    });

    it('discards it after anything that is not an error at all', () => {
        expect(reusableAfter(undefined)).toBe(false);
        expect(reusableAfter('failed')).toBe(false);
    });
});

/** A pool of one connection that records each statement and fails the one named. */
const recordingPool = (failing: string, failure: Error) => {
    const statements: string[] = [];
    const released: (boolean | undefined)[] = [];
    const client: Connection = {
        query: <R>(text: string) => {
            statements.push(text);
            if (text === failing) return Promise.reject(failure);
            return Promise.resolve({ rows: [] as R[], rowCount: 0 });
        },
        release: (destroy?: boolean) => {
            released.push(destroy);
        },
    };
    const pool: ConnectionPool = {
        connect: () => Promise.resolve(client),
        query: (text, values) => client.query(text, values),
    };
    return { pool, statements, released };
};

const terminated = () =>
    Object.assign(new pg.DatabaseError('terminating connection', 0, 'error'), {
        severity: 'FATAL',
        code: '57P01',
    });

const serializationFailure = () =>
    Object.assign(new pg.DatabaseError('could not serialize access', 0, 'error'), {
        severity: 'ERROR',
        code: '40001',
    });

describe('withTenant', () => {
    it('sends no rollback after a commit that failed, and keeps the connection', async () => {
        const { pool, statements, released } = recordingPool('commit', serializationFailure());
        await expect(withTenant(pool, 'm', () => Promise.resolve('read'))).rejects.toMatchObject({
            code: '40001',
        });
        expect(statements.at(-1)).toBe('commit');
        expect(released).toEqual([false]);
    });

    it('discards the connection after a commit the server failed as it closed the session', async () => {
        const { pool, statements, released } = recordingPool('commit', terminated());
        await expect(withTenant(pool, 'm', () => Promise.resolve('read'))).rejects.toMatchObject({
            code: '57P01',
        });
        expect(statements.at(-1)).toBe('commit');
        expect(released).toEqual([true]);
    });

    it('rolls back after the work fails inside the transaction', async () => {
        const { pool, statements, released } = recordingPool('select 1', serializationFailure());
        await expect(
            withTenant(pool, 'm', (client) => client.query('select 1'))
        ).rejects.toMatchObject({ code: '40001' });
        expect(statements.at(-1)).toBe('rollback');
        expect(released).toEqual([false]);
    });
});
