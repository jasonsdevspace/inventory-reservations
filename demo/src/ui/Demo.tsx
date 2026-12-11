import {
    Button,
    Callout,
    type CalloutTone,
    ChoiceField,
    InputField,
} from '@jasonsdevspace/design-kit/react';
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import {
    activelyHeld,
    holdStates,
    isExpired,
    outstandingForOrder,
    reservedForOrders,
    salableQuantity,
} from '../../../src/domain/index.js';
import type { LedgerEntry, OversellPolicy, Rejection, Stock } from '../../../src/domain/types.js';
import { DEMO_MERCHANTS, DEMO_STOCK } from '../../../src/postgres/seed/demo-data.js';
import type { Outcome } from '../../../src/postgres/store/store.js';
import type { DemoDatabase } from '../db/boot.js';
import { Ledger } from './Ledger.js';
import { RulesPanel } from './RulesPanel.js';

const strict: OversellPolicy = { kind: 'strict' };

/**
 * The shortest hold the schema allows, so a visitor can watch one expire.
 * The service's default is 15 minutes.
 */
const DEMO_HOLD_SECONDS = 60;

interface Inventory {
    readonly stock: Stock;
    readonly entries: readonly LedgerEntry[];
    readonly now: Date;
}

export interface Report {
    readonly tone: 'ok' | 'refused' | 'info';
    readonly text: string;
    readonly detail?: unknown;
}

/** Why the domain refused, in a sentence. The raw rejection stays one click away. */
const because = (rejection: Rejection): string => {
    switch (rejection.kind) {
        case 'insufficient_salable':
            return `only ${rejection.available} available, ${rejection.requested} asked for`;
        case 'exceeds_commitment':
            return `the order has only ${rejection.outstanding} outstanding`;
        case 'invalid_quantity':
            return 'quantities are whole units above zero';
        case 'unknown_hold':
            return 'no such hold';
        case 'hold_exists':
            return 'that hold id has been used before';
        case 'hold_ended':
            return 'the hold already ended';
        case 'hold_expired':
            return `the hold expired, and ${rejection.available} can be ordered directly instead`;
        case 'hold_at_limit':
            return 'the hold is already as long as a hold can last';
    }
};

/** Describes what the store answered, in the words a visitor would use. */
const describe = (action: string, outcome: Outcome): Report => {
    switch (outcome.kind) {
        case 'applied':
        case 'replayed': {
            const { result } = outcome;
            if (outcome.kind === 'replayed') {
                return {
                    tone: 'ok',
                    text: `${action}: the key was already used, so the store returned the first answer and placed nothing new.`,
                    detail: result,
                };
            }
            if (result.ok) {
                return {
                    tone: 'ok',
                    text: `${action}: the store appended ${result.entries.length === 1 ? 'one entry' : `${result.entries.length} entries`}.`,
                    detail: result.entries,
                };
            }
            return {
                tone: 'refused',
                text: `${action} was refused: ${because(result.rejection)}.`,
                detail: result.rejection,
            };
        }
        case 'contention':
            return {
                tone: 'refused',
                text: `${action} was refused: the store gave up after retrying. Try again.`,
                detail: outcome,
            };
        case 'in_flight':
            return {
                tone: 'refused',
                text: `${action} was refused: the same request is still being handled. Wait for it to finish.`,
                detail: outcome,
            };
        case 'key_reused':
            return {
                tone: 'refused',
                text: `${action} was refused: that receipt was used for a different order. Place a new order instead.`,
                detail: outcome,
            };
        case 'unknown_sku':
            return {
                tone: 'refused',
                text: `${action} was refused: no such product for this merchant.`,
                detail: outcome,
            };
    }
};

export const Demo = ({ demo }: { readonly demo: DemoDatabase }) => {
    const [merchantId, setMerchantId] = useState<string>(DEMO_MERCHANTS[0].id);
    const skus = useMemo(
        () => DEMO_STOCK.filter((row) => row.merchantId === merchantId).map((row) => row.sku),
        [merchantId]
    );
    const [sku, setSku] = useState('DEMO-1');
    const [inventories, setInventories] = useState<Record<string, Inventory>>({});
    // Each report keeps the id it was given, so a disclosure left open stays with its report as
    // newer ones arrive above it.
    const [reports, setReports] = useState<(Report & { readonly id: number })[]>([]);
    const reportId = useRef(0);
    const [quantity, setQuantity] = useState(1);
    const [busy, setBusy] = useState(false);
    const counter = useRef({ order: 0, cart: 0 });
    const lastPlacement = useRef<
        { sku: string; orderId: string; quantity: number; key: string } | undefined
    >(undefined);

    const refresh = useCallback(async () => {
        const next: Record<string, Inventory> = {};
        for (const item of skus) {
            const inventory = await demo.store.readInventory(merchantId, item);
            if (inventory) next[item] = inventory;
        }
        setInventories(next);
    }, [demo, merchantId, skus]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    useEffect(() => {
        if (!skus.includes(sku)) setSku(skus[0] ?? 'DEMO-1');
    }, [skus, sku]);

    const report = (entry: Report) => {
        const id = ++reportId.current;
        setReports((current) => [{ ...entry, id }, ...current].slice(0, 6));
    };

    const act = async (action: string, work: () => Promise<Outcome>) => {
        setBusy(true);
        try {
            report(describe(action, await work()));
        } catch (error) {
            report({ tone: 'refused', text: `${action} failed: ${String(error)}` });
        } finally {
            await refresh();
            setBusy(false);
        }
    };

    const current = inventories[sku];
    const policyNow = current?.now ?? new Date();
    const entries = current?.entries ?? [];
    const holds = holdStates(entries).filter((state) => state.held > 0);
    const orders = [
        ...new Set(entries.flatMap((entry) => ('holdId' in entry ? [] : [entry.orderId]))),
    ]
        .map((orderId) => ({ orderId, outstanding: outstandingForOrder(entries, orderId) }))
        .filter((order) => order.outstanding > 0);

    // A running hold changes what can be sold the moment it expires, so the
    // page rereads once a second while any is active.
    const anyActive = holds.some((state) => !isExpired(state, policyNow));
    useEffect(() => {
        if (!anyActive) return;
        const timer = setInterval(() => void refresh(), 1000);
        return () => clearInterval(timer);
    }, [anyActive, refresh]);

    const nextId = (prefix: 'order' | 'cart') => {
        counter.current[prefix] += 1;
        return `${prefix}-${counter.current[prefix]}`;
    };

    const placeOrder = () => {
        const orderId = nextId('order');
        const key = `key-${orderId}`;
        lastPlacement.current = { sku, orderId, quantity, key };
        return act(`Order ${orderId} for ${quantity}`, () =>
            demo.store.placeOrder({ merchantId, sku, orderId, quantity }, strict, {
                merchantId,
                key,
                endpoint: 'place',
                requestHash: `${sku}:${orderId}:${quantity}`,
            })
        );
    };

    const retryLast = () => {
        const last = lastPlacement.current;
        if (!last) return;
        return act(`Retry of ${last.orderId}`, () =>
            demo.store.placeOrder(
                { merchantId, sku: last.sku, orderId: last.orderId, quantity: last.quantity },
                strict,
                {
                    merchantId,
                    key: last.key,
                    endpoint: 'place',
                    requestHash: `${last.sku}:${last.orderId}:${last.quantity}`,
                }
            )
        );
    };

    const shipOrCancel = (verb: 'Ship' | 'Cancel', orderId: string) => {
        const line = { merchantId, sku, orderId, quantity: 1 };
        void act(`${verb} 1 of ${orderId}`, () =>
            verb === 'Ship' ? demo.store.shipOrder(line) : demo.store.cancelOrder(line)
        );
    };

    return (
        <section id="live" tabIndex={-1} aria-label="Run the service">
            <div className="dk-stack dk-stack-heading">
                <h2>Run the service</h2>
                <p className="dk-note">
                    This is the service's own store code, running against Postgres{' '}
                    {demo.postgresVersion} in this page, with the same schema, roles and row level
                    security as a deployment. Everything you do here is a real transaction.
                </p>
            </div>

            <ChoiceField
                label="Merchant"
                name="merchant"
                hint="Each merchant sees only its own stock."
                cards
                choices={DEMO_MERCHANTS.map((merchant) => ({
                    value: merchant.id,
                    label: merchant.name,
                    checked: merchant.id === merchantId,
                    onChange: () => setMerchantId(merchant.id),
                }))}
            />

            <ChoiceField
                label="Product"
                name="product"
                cards
                choices={skus.flatMap((item) => {
                    const inventory = inventories[item];
                    if (!inventory) return [];
                    const salable = salableQuantity(
                        inventory.stock,
                        inventory.entries,
                        strict,
                        inventory.now
                    );
                    return [
                        {
                            value: item,
                            label: item,
                            figure: salable,
                            hint: `available of ${inventory.stock.physical}`,
                            checked: item === sku,
                            onChange: () => setSku(item),
                        },
                    ];
                })}
            />

            {current && (
                <section className="dk-panel" aria-label={`Working with ${sku}`}>
                    <Breakdown inventory={current} />

                    <InputField
                        label="Quantity"
                        type="number"
                        min={1}
                        max={50}
                        measure="short"
                        value={quantity}
                        onChange={(event) =>
                            setQuantity(Math.max(1, Number(event.target.value) || 1))
                        }
                    />
                    <div className="dk-actions">
                        <Button off={busy} onClick={() => void placeOrder()}>
                            Place an order
                        </Button>
                        <Button
                            off={busy || !lastPlacement.current}
                            onClick={() => void retryLast()}
                        >
                            Retry the last order
                        </Button>
                        <Button
                            off={busy}
                            onClick={() => {
                                const holdId = nextId('cart');
                                void act(`Hold ${holdId} for ${quantity}`, () =>
                                    demo.store.placeHold(
                                        {
                                            merchantId,
                                            sku,
                                            holdId,
                                            quantity,
                                            lifetimeSeconds: DEMO_HOLD_SECONDS,
                                        },
                                        strict
                                    )
                                );
                            }}
                        >
                            Hold for checkout
                        </Button>
                    </div>

                    {(orders.length > 0 || holds.length > 0) && (
                        <ul className="dk-rows" role="list" aria-label="Open orders and holds">
                            {orders.map((order) => (
                                <li key={order.orderId}>
                                    <div className="dk-row">
                                        <span className="dk-row-text">
                                            <span className="dk-row-title">
                                                {order.orderId} has {order.outstanding} reserved
                                            </span>
                                        </span>
                                        <span className="dk-row-actions">
                                            <Button
                                                off={busy}
                                                onClick={() => shipOrCancel('Ship', order.orderId)}
                                            >
                                                Ship 1
                                                <span className="dk-visually-hidden">
                                                    {' '}
                                                    of {order.orderId}
                                                </span>
                                            </Button>
                                            <Button
                                                off={busy}
                                                onClick={() =>
                                                    shipOrCancel('Cancel', order.orderId)
                                                }
                                            >
                                                Cancel 1
                                                <span className="dk-visually-hidden">
                                                    {' '}
                                                    of {order.orderId}
                                                </span>
                                            </Button>
                                        </span>
                                    </div>
                                </li>
                            ))}
                            {holds.map((state) => {
                                const expired = isExpired(state, policyNow);
                                const seconds = Math.max(
                                    0,
                                    Math.ceil(
                                        (state.expiresAt.getTime() - policyNow.getTime()) / 1000
                                    )
                                );
                                return (
                                    <li key={state.holdId}>
                                        <div className="dk-row">
                                            <span className="dk-row-text">
                                                <span className="dk-row-title">
                                                    {state.holdId} holds {state.held}
                                                </span>
                                                <span className="dk-visually-hidden">, </span>
                                                <span className="dk-row-detail">
                                                    {expired
                                                        ? 'Expired and no longer counted'
                                                        : `Expires in ${seconds}s`}
                                                </span>
                                            </span>
                                            <span className="dk-row-actions">
                                                <Button
                                                    off={busy}
                                                    onClick={() => {
                                                        const orderId = nextId('order');
                                                        void act(
                                                            `Convert ${state.holdId} into ${orderId}`,
                                                            () =>
                                                                demo.store.convertHold(
                                                                    {
                                                                        merchantId,
                                                                        sku,
                                                                        holdId: state.holdId,
                                                                        orderId,
                                                                    },
                                                                    strict
                                                                )
                                                        );
                                                    }}
                                                >
                                                    Pay and convert
                                                    <span className="dk-visually-hidden">
                                                        {' '}
                                                        {state.holdId}
                                                    </span>
                                                </Button>
                                                {expired ? (
                                                    <Button
                                                        off={busy}
                                                        onClick={() =>
                                                            void act('The cleanup job', async () =>
                                                                demo.store.expireHolds({
                                                                    merchantId,
                                                                    sku,
                                                                })
                                                            )
                                                        }
                                                    >
                                                        Run the cleanup job
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        off={busy}
                                                        onClick={() =>
                                                            void act(
                                                                `Release ${state.holdId}`,
                                                                () =>
                                                                    demo.store.releaseHold(
                                                                        {
                                                                            merchantId,
                                                                            sku,
                                                                            holdId: state.holdId,
                                                                        },
                                                                        strict
                                                                    )
                                                            )
                                                        }
                                                    >
                                                        Release
                                                        <span className="dk-visually-hidden">
                                                            {' '}
                                                            {state.holdId}
                                                        </span>
                                                    </Button>
                                                )}
                                            </span>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}

                    <ol className="dk-stack dk-stack-pair" role="list" aria-live="polite">
                        {reports.map((entry) => (
                            <li key={entry.id}>
                                <Callout tone={TONES[entry.tone]}>
                                    {entry.text}
                                    {entry.detail !== undefined && <Detail value={entry.detail} />}
                                </Callout>
                            </li>
                        ))}
                    </ol>

                    <Ledger entries={entries} now={policyNow} />
                </section>
            )}

            <RulesPanel demo={demo} merchantId={merchantId} onChange={refresh} />
        </section>
    );
};

/** The kit's tone for each kind of answer. */
export const TONES = { ok: 'success', refused: 'danger', info: 'info' } as const satisfies Record<
    Report['tone'],
    CalloutTone
>;

/** What the store returned, out of the way until someone wants it. */
export const Detail = ({ value }: { readonly value: unknown }) => {
    const id = useId();
    return (
        <details>
            <summary id={id}>What the store returned</summary>
            <pre className="dk-code" role="region" aria-labelledby={id} tabIndex={0} translate="no">
                <code>{JSON.stringify(value, null, 2)}</code>
            </pre>
        </details>
    );
};

/** On hand, split into what is reserved, held in checkouts, and available. */
const Breakdown = ({ inventory }: { readonly inventory: Inventory }) => {
    const { stock, entries, now } = inventory;
    const reserved = -reservedForOrders(entries);
    const held = activelyHeld(entries, now);
    const available = salableQuantity(stock, entries, strict, now);
    const total = Math.max(stock.physical, reserved + held + Math.max(available, 0), 1);
    const width = (value: number) => `${(Math.max(value, 0) / total) * 100}%`;

    return (
        <>
            <div className="breakdown-bar" aria-hidden="true">
                <span className="reserved" style={{ width: width(reserved) }} />
                <span className="held" style={{ width: width(held) }} />
                <span className="free" style={{ width: width(available) }} />
            </div>
            <dl className="breakdown-figures">
                <div>
                    <dt>On hand</dt>
                    <dd>{stock.physical}</dd>
                </div>
                <div className="reserved">
                    <dt>Reserved for orders</dt>
                    <dd>{reserved}</dd>
                </div>
                <div className="held">
                    <dt>Held in checkouts</dt>
                    <dd>{held}</dd>
                </div>
                <div className="free">
                    <dt>Available</dt>
                    <dd>{available}</dd>
                </div>
            </dl>
        </>
    );
};
