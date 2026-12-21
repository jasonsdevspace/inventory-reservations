import { withTenant } from '../../../src/postgres/pool/connection.js';
import { reconcileAll } from '../../../src/postgres/reconcile/reconcile.js';
import { DEMO_MERCHANTS, DEMO_STOCK } from '../../../src/postgres/seed/demo-data.js';
import { createStore } from '../../../src/postgres/store/store.js';
import { type Answer, judgeCheck, judgeRefusal, judgeUnnamedRead, watchedPools } from './tries.js';

/*
 * The tries under "Try to break it", each the SQL it sends and how its answer is judged. Kept apart
 * from the panel so every try can be run in a test without a page.
 */

/** The pools a try runs through, each telling the try's record of every statement it sends. */
export type Pools = ReturnType<typeof watchedPools>;

/** What a try returns: its answer, and what the daily check found where it ran. */
export interface Result {
    readonly answer: Answer;
    readonly findings?: unknown;
}

/** The cards that each make one try. */
export type AttemptKey = 'store-edit' | 'owner-edit' | 'unnamed-read' | 'other-store';

/**
 * A way a visitor can try to get past the rules, answered by Postgres itself. Each runs its own SQL
 * through pools of its own, so the record shows that press's statements and no one else's.
 */
export interface Attempt {
    /** The card it belongs to, whose words the panel holds. */
    readonly key: AttemptKey;
    readonly run: (pools: Pools, merchantId: string) => Promise<Result>;
}

/** Runs a write the rules should refuse, and judges Postgres's answer by the code it gives. */
const refused = async (
    work: Promise<unknown>,
    expected: string,
    wentThrough: string
): Promise<Result> => {
    try {
        await work;
        return { answer: judgeRefusal({ ok: true }, expected, wentThrough) };
    } catch (error) {
        return { answer: judgeRefusal({ ok: false, error }, expected, wentThrough) };
    }
};

/** The store a visitor is not, whose history a try writes into. */
export const otherStore = (merchantId: string) =>
    DEMO_MERCHANTS.find((merchant) => merchant.id !== merchantId)?.id ?? merchantId;

// Postgres's codes for the refusals these rules raise: a missing privilege, and the trigger's own.
const INSUFFICIENT_PRIVILEGE = '42501';
const RAISE_EXCEPTION = 'P0001';

export const ATTEMPTS: readonly Attempt[] = [
    {
        key: 'store-edit',
        run: ({ app }) =>
            refused(
                app.query('update reservations set quantity = -99'),
                INSUFFICIENT_PRIVILEGE,
                'The change went through.'
            ),
    },
    {
        key: 'owner-edit',
        run: ({ owner }) =>
            refused(
                owner.query('update reservations set quantity = -99'),
                RAISE_EXCEPTION,
                'The change went through.'
            ),
    },
    {
        key: 'unnamed-read',
        run: async ({ app }) => {
            const { rows } = await app.query<{ n: number }>('select count(*)::int as n from stock');
            return { answer: judgeUnnamedRead(rows[0]?.n ?? 0) };
        },
    },
    {
        key: 'other-store',
        run: ({ app }, merchantId) =>
            refused(
                withTenant(app, merchantId, (client) =>
                    client.query(
                        `insert into reservations (merchant_id, sku, order_id, quantity, reason)
                         values ($1, 'DEMO-1', 'intruder', -1, 'order_placed')`,
                        [otherStore(merchantId)]
                    )
                ),
                INSUFFICIENT_PRIVILEGE,
                'The entry went in.'
            ),
    },
];

/** A bad entry waiting for its fix, kept with the store and item it went to. */
export interface BadEntry {
    readonly merchantId: string;
    readonly sku: string;
}

/** The store's last item, which the live store above leaves alone. */
export const lastItem = (merchantId: string) =>
    DEMO_STOCK.filter((row) => row.merchantId === merchantId).at(-1)?.sku ?? 'DEMO-1';

const writeByHand = (owner: Pools['owner'], entry: BadEntry, quantity: number, reason: string) =>
    owner.query(
        `insert into reservations (merchant_id, sku, order_id, quantity, reason)
         values ($1, $2, 'by-hand', $3, $4)`,
        [entry.merchantId, entry.sku, quantity, reason]
    );

/** The daily check, run through the try's own pool, its reads of each item included. */
export const dailyCheck = ({ app }: Pools) =>
    reconcileAll(app, createStore(app, 'row_lock'), { policy: { kind: 'strict' } });

/** Writes a cancellation, as the owner, for an order that never reserved anything. */
export const writeBadEntry = async (
    pools: Pools,
    entry: BadEntry,
    item: string
): Promise<Result> => {
    await writeByHand(pools.owner, entry, 5, 'order_canceled');
    return {
        answer: {
            verdict: 'info',
            text: `The owner wrote a cancellation of 5 on "${item}", for an order that never reserved any. Run the daily check to see whether it is caught.`,
        },
    };
};

/** Runs the daily check and says what it found. */
export const runDailyCheck = async (pools: Pools): Promise<Result> => {
    const findings = await dailyCheck(pools);
    return { answer: judgeCheck(findings.length, false), findings };
};

/** Writes the correcting entry, as the owner, then runs the daily check again. */
export const fixBadEntry = async (pools: Pools, entry: BadEntry): Promise<Result> => {
    await writeByHand(pools.owner, entry, -5, 'adjustment');
    const findings = await dailyCheck(pools);
    return { answer: judgeCheck(findings.length, true), findings };
};
