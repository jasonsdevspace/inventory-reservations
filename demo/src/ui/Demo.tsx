import {
    Button,
    Callout,
    type CalloutTone,
    ChoiceField,
    InputField,
    useFormRefusal,
    useKeptFocus,
    useStatus,
} from '@jasonsdevspace/design-kit/react';
import {
    type FormEvent,
    type ReactNode,
    type RefObject,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from 'react';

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
import type { Outcome, Store } from '../../../src/postgres/store/store.js';
import type { DemoDatabase } from '../db/boot.js';
import { Ledger } from './Ledger.js';
import { oneAtATime } from './one-at-a-time.js';
import { QueriesPanel } from './QueriesPanel.js';
import { QuerySection } from './QuerySection.js';
import { RulesPanel } from './RulesPanel.js';

const strict: OversellPolicy = { kind: 'strict' };

/**
 * The shortest hold the schema allows, so a visitor can watch one expire.
 * The service's default is 15 minutes.
 */
const DEMO_HOLD_SECONDS = 60;

/** The item the first step is about, chosen when the panel opens. */
const FIRST_ITEM = 'DEMO-SCARCE';

/** Each seeded product in a shopper's words. The code stays on its card, muted. */
const ITEM_NAMES: Readonly<Record<string, string>> = {
    'DEMO-SCARCE': 'The last item',
    'DEMO-1': 'An item in stock',
    'DEMO-PLENTIFUL': 'A well-stocked item',
    'DEMO-COMMITTED': 'A partly ordered item',
};

export const itemName = (sku: string) => ITEM_NAMES[sku] ?? sku;

/** A store's name, such as Acme Supply Co. */
export const storeName = (merchantId: string) =>
    DEMO_MERCHANTS.find((merchant) => merchant.id === merchantId)?.name ?? merchantId;

/** A store's items, with the first step's item first, which is the one a store opens on. */
const itemsOf = (merchantId: string) =>
    DEMO_STOCK.filter((row) => row.merchantId === merchantId)
        .map((row) => row.sku)
        .sort((a, b) => Number(b === FIRST_ITEM) - Number(a === FIRST_ITEM));

const openingItem = (merchantId: string) => itemsOf(merchantId)[0] ?? FIRST_ITEM;

/** Orders made before the visitor arrived, or written by hand under "Try to break it". */
const OTHER_NAMES: Readonly<Record<string, string>> = {
    'seed-order-1': 'An earlier order',
    'by-hand': 'An entry written by hand',
};

/** An order or a cart as a visitor reads it, so "order-1" is Order 1 and "cart-1" is Cart 1. */
export const named = (id: string) => {
    const counted = /^(order|cart)-(\d+)$/.exec(id);
    if (counted) return `${counted[1] === 'order' ? 'Order' : 'Cart'} ${counted[2] ?? ''}`;
    return OTHER_NAMES[id] ?? id;
};

/** "1 is" or "3 are", for a count of the item. */
const are = (count: number) => `${String(count)} ${count === 1 ? 'is' : 'are'}`;

/** "Cart 1", "Cart 1 and Cart 2", or "Cart 1, Cart 2 and Cart 3". */
const together = (names: readonly string[]) =>
    names.length < 2
        ? (names[0] ?? '')
        : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`;

interface Inventory {
    readonly stock: Stock;
    readonly entries: readonly LedgerEntry[];
    readonly now: Date;
}

/**
 * An answer as the page shows it. A refusal is the store's rules holding and a failure is the
 * store unable to answer, so each has its own word before the message for a screen reader.
 */
export interface Report {
    readonly tone: 'ok' | 'refused' | 'failed' | 'info';
    readonly text: string;
    readonly detail?: unknown;
    /** The word read before the message, where it is not the tone's own. */
    readonly prefix?: string;
}

/** What a press asks of the store, named as the visitor knows it. */
interface Press {
    /** The button's words with the order or cart it was for, as the query log lists the press. */
    readonly title: string;
    /** The order or cart the press is about, as "Order 2" or "Cart 1". */
    readonly subject: string;
    /** What happened when the store did it, from the entries it wrote. */
    readonly done: (entries: readonly LedgerEntry[]) => string;
    /** What is said when the store could not answer at all. */
    readonly failed: string;
    /** What to do next when nothing is left to sell, where the visitor can do something. */
    readonly whenNoneLeft?: string;
    /** The store that answers, named when a press is sent again, since it may not be the one shown. */
    readonly store?: string;
}

/**
 * Why the store's rules refused, as a sentence. A sentence that already says the press was
 * refused is marked, so the word is not read twice, and keeps its reason apart for a retry.
 */
const because = (
    rejection: Rejection,
    subject: string
): { readonly text: string; readonly saysRefused?: true; readonly reason?: string } => {
    switch (rejection.kind) {
        case 'insufficient_salable': {
            const reason =
                rejection.available <= 0
                    ? 'None are left to sell.'
                    : `Only ${are(rejection.available)} left, and it asked for ${String(rejection.requested)}.`;
            return { text: `${subject} was refused. ${reason}`, saysRefused: true, reason };
        }
        case 'exceeds_commitment':
            return {
                text:
                    rejection.outstanding <= 0
                        ? `${subject} has nothing left to ship or cancel.`
                        : `${subject} has only ${String(rejection.outstanding)} left to ship or cancel.`,
            };
        case 'invalid_quantity':
            return { text: 'Quantities are whole numbers above 0.' };
        case 'unknown_hold':
            return { text: 'That cart does not exist.' };
        case 'hold_exists':
            return { text: "That cart's name was used before." };
        case 'hold_ended':
            return { text: `${subject} is already closed.` };
        case 'hold_expired':
            return {
                text:
                    rejection.available > 0
                        ? `${subject} ran out of time, but ${are(rejection.available)} still for sale. Place an order instead.`
                        : `${subject} ran out of time, and none are left to sell.`,
            };
        case 'hold_at_limit':
            return { text: `${subject} already has as much time as a cart can have.` };
    }
};

/** Describes a press sent again with its receipt, naming the store that answered it. */
const describeReplay = (
    press: Press,
    result: Extract<Outcome, { kind: 'replayed' }>['result']
): Report => {
    const again = `${press.store ?? 'The store'} got ${press.subject} again with the same receipt. It placed nothing new and`;
    if (result.ok)
        return { tone: 'ok', text: `${again} gave the first answer back.`, detail: result };
    const first = because(result.rejection, press.subject);
    return {
        tone: 'refused',
        text: `${again} refused it again. ${first.reason ?? first.text}`,
        detail: result,
    };
};

/** Describes what the store answered, saying what happened to the shopper before why. */
const describe = (press: Press, outcome: Outcome): Report => {
    const { subject } = press;
    switch (outcome.kind) {
        case 'applied':
        case 'replayed': {
            const { result } = outcome;
            if (outcome.kind === 'replayed') return describeReplay(press, outcome.result);
            if (result.ok) {
                return { tone: 'ok', text: press.done(result.entries), detail: result.entries };
            }
            const refusal = because(result.rejection, subject);
            const next =
                press.whenNoneLeft &&
                result.rejection.kind === 'insufficient_salable' &&
                result.rejection.available <= 0
                    ? ` ${press.whenNoneLeft}`
                    : '';
            return {
                tone: 'refused',
                text: `${refusal.text}${next}`,
                detail: result.rejection,
                ...(refusal.saysRefused ? { prefix: '' } : {}),
            };
        }
        case 'contention':
            return {
                tone: 'failed',
                text: `The store was too busy to take ${subject}. Try again.`,
                detail: outcome,
            };
        case 'in_flight':
            return {
                tone: 'failed',
                text: `${subject} is still being placed. Wait for it to finish.`,
                detail: outcome,
            };
        case 'key_reused':
            return {
                tone: 'refused',
                text: 'That receipt belongs to a different order. Place a new order instead.',
                detail: outcome,
            };
        case 'unknown_sku':
            return { tone: 'failed', text: 'This store does not sell that item.', detail: outcome };
    }
};

/** The most one order or cart may ask for on this page. */
const MOST = 50;

/** What the quantity needs, whichever way it is wrong, so one sentence answers them all. */
const QUANTITY_NEEDS = `Enter a whole number from 1 to ${String(MOST)}.`;
const QUANTITY_WORDS = {
    valueMissing: QUANTITY_NEEDS,
    badInput: QUANTITY_NEEDS,
    rangeUnderflow: QUANTITY_NEEDS,
    rangeOverflow: QUANTITY_NEEDS,
    stepMismatch: QUANTITY_NEEDS,
};

/** A cart needs an item with some left, which the first step has used up on the last item. */
const CHOOSE_FIRST = 'First, choose an item that still has some left.';
const CHOOSE_ANOTHER = 'Choose an item that still has some left.';

/** What is said when the visitor chooses a store, once its stock is shown. */
const STORE_SHOWN = (store: string, item: string) =>
    `${store}'s stock is shown. ${item} is chosen.`;

/** What is said when a store's stock could not be read. */
const STORE_FAILED = (store: string, shown: string) =>
    `${store}'s stock could not be read. ${shown}'s is still shown. Choose ${store} again.`;

/** The kit's tone for each kind of answer. */
export const TONES = {
    ok: 'success',
    refused: 'danger',
    failed: 'danger',
    info: 'info',
} as const satisfies Record<Report['tone'], CalloutTone>;

/**
 * The word a screen reader hears before each kind of answer. A refusal has its own, since the
 * danger tone's "Error:" would call the store's rules holding a fault.
 */
const WORDS = {
    ok: 'Success:',
    refused: 'Refused:',
    failed: 'Error:',
    info: '',
} as const satisfies Record<Report['tone'], string>;

const wordOf = (report: Report) => report.prefix ?? WORDS[report.tone];

export const Demo = ({ demo }: { readonly demo: DemoDatabase }) => {
    const say = useStatus();
    const titleId = useId();
    const [merchantId, setMerchantId] = useState<string>(DEMO_MERCHANTS[0].id);
    // The store the visitor chose, shown on its radio at once, while the panel goes on showing the
    // store it shows until the chosen one's stock has been read.
    const [chosenStore, setChosenStore] = useState<string>(DEMO_MERCHANTS[0].id);
    const skus = useMemo(() => itemsOf(merchantId), [merchantId]);
    const [sku, setSku] = useState(() => openingItem(DEMO_MERCHANTS[0].id));
    const [inventories, setInventories] = useState<Record<string, Inventory>>({});
    // Each report keeps the id it was given, so a disclosure left open stays with its report as
    // newer ones arrive above it.
    const [reports, setReports] = useState<(Report & { readonly id: number })[]>([]);
    const reportId = useRef(0);
    // The quantity as it was typed, so a field cleared by keyboard stays empty for the next digit.
    const [quantity, setQuantity] = useState('1');
    const [quantityError, setQuantityError] = useState<string>();
    const quantityFormId = useId();
    const holdButton = useRef<HTMLButtonElement>(null);
    // A quantity the field cannot take stops the submit before anything is sent. Focus goes to the
    // field, and its error is said on the page's status line.
    const [quantityForm] = useFormRefusal<HTMLFormElement>({
        errorWords: QUANTITY_WORDS,
        onInvalid: (failures) => setQuantityError(failures[0]?.words),
    });
    const [busy, setBusy] = useState(false);
    // How many times the store's data has changed, so the copy a visitor's own query runs in can say
    // when it has fallen behind.
    const [changes, setChanges] = useState(0);
    const changed = () => setChanges((count) => count + 1);
    const counter = useRef({ order: 0, cart: 0 });
    const rowList = useRef<HTMLUListElement>(null);
    // The order each paid cart became, so focus can follow the cart to its order's row.
    const becameOrder = useRef(new Map<string, string>());
    // The store that took the order is kept with it, so a retry goes back there, whichever store
    // is chosen by then.
    const lastPlacement = useRef<
        | { merchantId: string; sku: string; orderId: string; quantity: number; key: string }
        | undefined
    >(undefined);

    // Every read the page makes to redraw itself, told to the query log apart from the presses.
    const read = useCallback(
        (merchant: string, items: readonly string[]) =>
            demo.log.read(async (watch) => {
                const { store } = demo.watched(watch);
                const next: Record<string, Inventory> = {};
                for (const item of items) {
                    const inventory = await store.readInventory(merchant, item);
                    if (inventory) next[item] = inventory;
                }
                return next;
            }),
        [demo]
    );

    // A read that fails leaves the stock as it was last shown, and the query log keeps what the
    // database said to it. The next press or the next second reads again.
    const refresh = useCallback(async () => {
        try {
            setInventories(await read(merchantId, skus));
        } catch {
            // Nothing to draw.
        }
    }, [read, merchantId, skus]);

    useEffect(() => {
        void refresh();
    }, [refresh]);

    // The list on the page is a history read at the visitor's own pace. Each answer is also said
    // on the page's status line as a message of its own, so the same words said twice, as a second
    // retry gives, are heard twice, and the technical details are never read with them.
    const report = (entry: Report) => {
        const id = ++reportId.current;
        setReports((current) => [{ ...entry, id }, ...current].slice(0, 6));
        say([wordOf(entry), entry.text].filter(Boolean).join(' '));
    };

    // Each press runs through a store of its own, since a reread can fall between its transactions
    // and its statements would be mixed with that reread's on a shared one.
    const act = async (press: Press, work: (store: Store) => Promise<Outcome>) => {
        setBusy(true);
        try {
            const outcome = await demo.log.press<Outcome>(
                {
                    title: press.title,
                    answer: (answered) => describe(press, answered).text,
                    failed: press.failed,
                },
                (watch) => work(demo.watched(watch).store)
            );
            if (
                outcome.kind === 'applied' &&
                outcome.result.ok &&
                outcome.result.entries.length > 0
            ) {
                changed();
            }
            report(describe(press, outcome));
        } catch (error) {
            report({ tone: 'failed', text: press.failed, detail: String(error) });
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
    // page rereads once a second while any is active. A second that comes
    // while the last reread is still running is skipped, so a slow database is
    // never sent more than it can answer.
    const anyActive = holds.some((state) => !isExpired(state, policyNow));
    useEffect(() => {
        if (!anyActive) return;
        const timer = setInterval(oneAtATime(refresh), 1000);
        return () => clearInterval(timer);
    }, [anyActive, refresh]);

    const nextId = (prefix: 'order' | 'cart') => {
        counter.current[prefix] += 1;
        return `${prefix}-${String(counter.current[prefix])}`;
    };

    const placeOrder = (asked: number) => {
        const orderId = nextId('order');
        const key = `key-${orderId}`;
        const subject = named(orderId);
        lastPlacement.current = { merchantId, sku, orderId, quantity: asked, key };
        return act(
            {
                title: `Place an order, ${subject}`,
                subject,
                done: () => `${subject} went through, with ${String(asked)} set aside for it.`,
                failed: `${subject} could not be sent. Try again.`,
            },
            (store) =>
                store.placeOrder({ merchantId, sku, orderId, quantity: asked }, strict, {
                    merchantId,
                    key,
                    endpoint: 'place',
                    requestHash: `${sku}:${orderId}:${String(asked)}`,
                })
        );
    };

    const retryLast = () => {
        const last = lastPlacement.current;
        if (!last) return;
        const subject = named(last.orderId);
        return act(
            {
                title: `Retry the last order, ${subject}`,
                subject,
                store: storeName(last.merchantId),
                done: () =>
                    `${subject} went through, with ${String(last.quantity)} set aside for it.`,
                failed: `${subject} could not be sent again. Try again.`,
            },
            (store) =>
                store.placeOrder(
                    {
                        merchantId: last.merchantId,
                        sku: last.sku,
                        orderId: last.orderId,
                        quantity: last.quantity,
                    },
                    strict,
                    {
                        merchantId: last.merchantId,
                        key: last.key,
                        endpoint: 'place',
                        requestHash: `${last.sku}:${last.orderId}:${String(last.quantity)}`,
                    }
                )
        );
    };

    const placeHold = (asked: number) => {
        const holdId = nextId('cart');
        const subject = named(holdId);
        return act(
            {
                title: `Hold it in a cart, ${subject}`,
                subject,
                done: () =>
                    `${subject} holds ${String(asked)} for a minute while the shopper pays.`,
                failed: `${subject} could not be filled. Try again.`,
                whenNoneLeft: CHOOSE_ANOTHER,
            },
            (store) =>
                store.placeHold(
                    {
                        merchantId,
                        sku,
                        holdId,
                        quantity: asked,
                        lifetimeSeconds: DEMO_HOLD_SECONDS,
                    },
                    strict
                )
        );
    };

    // An order and a cart take the same quantity, so both buttons submit the one form that checks
    // it. Enter in the field submits as "Place an order" does.
    const submitQuantity = (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setQuantityError(undefined);
        const { submitter } = event.nativeEvent as SubmitEvent;
        const asked = Number(quantity);
        void (submitter !== null && submitter === holdButton.current
            ? placeHold(asked)
            : placeOrder(asked));
    };

    const shipOrCancel = (verb: 'Ship' | 'Cancel', orderId: string) => {
        const line = { merchantId, sku, orderId, quantity: 1 };
        const subject = named(orderId);
        void act(
            {
                title: `${verb} 1 from ${subject}`,
                subject,
                done: () =>
                    verb === 'Ship'
                        ? `Shipped 1 from ${subject}.`
                        : `Canceled 1 from ${subject}, so it is back on sale.`,
                failed: `${subject} could not be ${verb === 'Ship' ? 'shipped' : 'canceled'}. Try again.`,
            },
            (store) => (verb === 'Ship' ? store.shipOrder(line) : store.cancelOrder(line))
        );
    };

    const payFor = (holdId: string) => {
        const orderId = nextId('order');
        becameOrder.current.set(holdId, orderId);
        const subject = named(holdId);
        void act(
            {
                title: `Pay for ${subject}`,
                subject,
                done: () => `${subject} was paid for and became ${named(orderId)}.`,
                failed: `${subject} could not be paid for. Try again.`,
            },
            (store) => store.convertHold({ merchantId, sku, holdId, orderId }, strict)
        );
    };

    const empty = (holdId: string) => {
        const subject = named(holdId);
        void act(
            {
                title: `Empty ${subject}`,
                subject,
                done: (written) => {
                    const back = written.reduce((sum, entry) => sum + entry.quantity, 0);
                    return `${subject} was emptied, so ${are(back)} back on sale.`;
                },
                failed: `${subject} could not be emptied. Try again.`,
            },
            (store) => store.releaseHold({ merchantId, sku, holdId }, strict)
        );
    };

    const recordExpired = (holdId: string) =>
        void act(
            {
                title: `Record that it ran out, ${named(holdId)}`,
                subject: named(holdId),
                done: (written) => {
                    const carts = written.flatMap((entry) =>
                        'holdId' in entry ? [named(entry.holdId)] : []
                    );
                    return carts.length === 0
                        ? 'No cart had run out of time, so nothing was recorded.'
                        : `Recorded that ${together(carts)} ran out of time.`;
                },
                failed: 'The carts that ran out could not be recorded. Try again.',
            },
            (store) => store.expireHolds({ merchantId, sku })
        );

    // The new store's stock is read before it is shown, so the panel never leaves the page while
    // it loads, which would close "More to try" under the store choice just pressed.
    const chooseStore = async (id: string) => {
        const store = DEMO_MERCHANTS.find((merchant) => merchant.id === id)?.name ?? id;
        setChosenStore(id);
        try {
            const next = await read(id, itemsOf(id));
            const item = openingItem(id);
            setMerchantId(id);
            setSku(item);
            setInventories(next);
            say(STORE_SHOWN(store, itemName(item)));
        } catch (error) {
            const shown =
                DEMO_MERCHANTS.find((merchant) => merchant.id === merchantId)?.name ?? merchantId;
            setChosenStore(merchantId);
            report({ tone: 'failed', text: STORE_FAILED(store, shown), detail: String(error) });
        }
    };

    return (
        <section id="live" tabIndex={-1} aria-labelledby="live-title">
            <div className="dk-stack dk-stack-heading">
                <h2 id="live-title">Try it yourself</h2>
                <p className="dk-note">
                    A real store and its database run in this page, so every order you place here is
                    real.
                </p>
            </div>
            {sku === FIRST_ITEM && (
                <p className="dk-lead">
                    <strong>Start here.</strong> Press "Place an order" twice, once for each
                    shopper. The first gets the last item, and the second is told none are left.
                </p>
            )}

            {current && (
                <section className="dk-panel" aria-labelledby={titleId}>
                    <h3 className="dk-panel-title" id={titleId} tabIndex={-1}>
                        {itemName(sku)}
                    </h3>
                    <Breakdown inventory={current} />

                    {/* A form, as design-kit's reference writes a field with an action, so Enter in
                        the quantity places the order as the button does. */}
                    <form id={quantityFormId} ref={quantityForm} onSubmit={submitQuantity}>
                        <InputField
                            label="Quantity"
                            type="number"
                            min={1}
                            max={MOST}
                            required
                            measure="short"
                            value={quantity}
                            error={quantityError}
                            onChange={(event) => setQuantity(event.target.value)}
                            action={
                                <Button type="submit" accent busy={busy}>
                                    Place an order
                                </Button>
                            }
                        />
                    </form>

                    <details>
                        <summary>
                            <h3>More to try</h3>
                        </summary>
                        <div className="dk-stack">
                            <Try
                                title="A second try with the same receipt"
                                explains="When a connection drops, an app can send the same order twice. Each order carries a receipt, so the store places it once."
                            >
                                <div className="dk-actions">
                                    <Button
                                        off={busy || !lastPlacement.current}
                                        onClick={() => void retryLast()}
                                    >
                                        Retry the last order
                                    </Button>
                                </div>
                            </Try>
                            <Try
                                title="The cart that walked away"
                                explains={`A cart holds the item for a minute while the shopper pays. If time runs out, it goes back on sale. ${CHOOSE_FIRST}`}
                            >
                                <div className="dk-actions">
                                    <Button
                                        ref={holdButton}
                                        type="submit"
                                        form={quantityFormId}
                                        off={busy}
                                    >
                                        Hold it in a cart
                                    </Button>
                                </div>
                            </Try>
                            <Try
                                title="One store seeing another's stock"
                                explains="Acme and Globex share one database, and neither can see the other's stock."
                            >
                                <ChoiceField
                                    label="Store"
                                    name="store"
                                    row
                                    choices={DEMO_MERCHANTS.map((merchant) => ({
                                        value: merchant.id,
                                        label: merchant.name,
                                        checked: merchant.id === chosenStore,
                                        onChange: () => void chooseStore(merchant.id),
                                    }))}
                                />
                            </Try>
                        </div>
                    </details>

                    {(orders.length > 0 || holds.length > 0) && (
                        <ul
                            className="dk-rows"
                            role="list"
                            aria-label="Open orders and carts"
                            ref={rowList}
                        >
                            {orders.map((order, index) => (
                                <Row
                                    key={order.orderId}
                                    id={order.orderId}
                                    became={becameOrder}
                                    list={rowList}
                                    index={index}
                                    heading={titleId}
                                >
                                    <div className="dk-row">
                                        <span className="dk-row-text">
                                            <span className="dk-row-title">
                                                {named(order.orderId)} has {order.outstanding} set
                                                aside
                                            </span>
                                        </span>
                                        <span className="dk-row-actions">
                                            <Button
                                                off={busy}
                                                onClick={() => shipOrCancel('Ship', order.orderId)}
                                            >
                                                Ship 1{' '}
                                                <span className="dk-visually-hidden">
                                                    from {named(order.orderId)}
                                                </span>
                                            </Button>
                                            <Button
                                                off={busy}
                                                onClick={() =>
                                                    shipOrCancel('Cancel', order.orderId)
                                                }
                                            >
                                                Cancel 1{' '}
                                                <span className="dk-visually-hidden">
                                                    from {named(order.orderId)}
                                                </span>
                                            </Button>
                                        </span>
                                    </div>
                                </Row>
                            ))}
                            {holds.map((state, index) => {
                                const expired = isExpired(state, policyNow);
                                const seconds = Math.max(
                                    0,
                                    Math.ceil(
                                        (state.expiresAt.getTime() - policyNow.getTime()) / 1000
                                    )
                                );
                                const cart = named(state.holdId);
                                return (
                                    <Row
                                        key={state.holdId}
                                        id={state.holdId}
                                        became={becameOrder}
                                        list={rowList}
                                        index={orders.length + index}
                                        heading={titleId}
                                    >
                                        <div className="dk-row">
                                            <span className="dk-row-text">
                                                <span className="dk-row-title">
                                                    {cart} holds {state.held}
                                                </span>
                                                <span className="dk-visually-hidden">,</span>{' '}
                                                <span className="dk-row-detail">
                                                    {expired
                                                        ? 'Time ran out, so it is back on sale'
                                                        : `${String(seconds)} ${seconds === 1 ? 'second' : 'seconds'} left to pay`}
                                                </span>
                                            </span>
                                            <span className="dk-row-actions">
                                                <Button
                                                    off={busy}
                                                    onClick={() => payFor(state.holdId)}
                                                >
                                                    Pay for {cart}
                                                </Button>
                                                {expired ? (
                                                    <Button
                                                        off={busy}
                                                        onClick={() => recordExpired(state.holdId)}
                                                    >
                                                        Record that it ran out
                                                        <span className="dk-visually-hidden">
                                                            , {cart}
                                                        </span>
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        off={busy}
                                                        onClick={() => empty(state.holdId)}
                                                    >
                                                        Empty {cart}
                                                    </Button>
                                                )}
                                            </span>
                                        </div>
                                    </Row>
                                );
                            })}
                        </ul>
                    )}

                    {reports.length > 0 && (
                        <ol className="dk-stack dk-stack-pair" role="list" aria-label="Answers">
                            {reports.map((entry) => (
                                <li key={entry.id}>
                                    <Callout
                                        tone={TONES[entry.tone]}
                                        prefix={wordOf(entry)}
                                        detail={
                                            entry.detail !== undefined && (
                                                <Detail value={entry.detail} />
                                            )
                                        }
                                    >
                                        {entry.text}
                                    </Callout>
                                </li>
                            ))}
                        </ol>
                    )}

                    <Ledger entries={entries} now={policyNow} />
                </section>
            )}

            <ChoiceField
                label="Choose an item"
                name="item"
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
                            label: itemName(item),
                            figure: salable,
                            hint: (
                                <>
                                    available of {inventory.stock.physical}, code{' '}
                                    <span translate="no">{item}</span>
                                </>
                            ),
                            checked: item === sku,
                            onChange: () => setSku(item),
                        },
                    ];
                })}
            />

            <RulesPanel
                demo={demo}
                merchantId={merchantId}
                onChange={() => {
                    changed();
                    return refresh();
                }}
            />
            <QuerySection demo={demo} merchantId={merchantId} changes={changes} />
            <QueriesPanel log={demo.log} />
        </section>
    );
};

/**
 * An open order or cart. Its last action takes it away with focus on that action, so focus goes on
 * to the first control of the order a paid cart became, or else of the row now in its place, or of
 * the row before when it was last, and to the item's heading once no row is left.
 */
const Row = ({
    id,
    became,
    list,
    index,
    heading,
    children,
}: {
    readonly id: string;
    readonly became: RefObject<ReadonlyMap<string, string>>;
    readonly list: RefObject<HTMLUListElement | null>;
    readonly index: number;
    readonly heading: string;
    readonly children: ReactNode;
}) => {
    const row = useKeptFocus<HTMLLIElement>(
        () => {
            const rows = [...(list.current?.children ?? [])];
            const order = became.current.get(id);
            const next =
                rows.find(
                    (each) => order !== undefined && each.getAttribute('data-row') === order
                ) ??
                rows[index] ??
                rows.at(-1);
            return next?.querySelector('button') ?? null;
        },
        { fallbacks: [heading] }
    );
    return (
        <li ref={row} data-row={id}>
            {children}
        </li>
    );
};

/** One more thing to try: what it shows, then the control that shows it. */
const Try = ({
    title,
    explains,
    children,
}: {
    readonly title: string;
    readonly explains: string;
    readonly children: ReactNode;
}) => (
    <section className="dk-stack dk-stack-pair">
        <h4>{title}</h4>
        <p>{explains}</p>
        {children}
    </section>
);

/** What the store returned, out of the way until someone wants it. */
export const Detail = ({ value }: { readonly value: unknown }) => {
    const id = useId();
    return (
        <details>
            <summary id={id}>Show the technical details</summary>
            <pre className="dk-code" role="region" aria-labelledby={id} tabIndex={0} translate="no">
                <code>{JSON.stringify(value, null, 2)}</code>
            </pre>
        </details>
    );
};

/** On hand, split into what is set aside for orders, held in carts, and available. */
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
                    <dt>Set aside for orders</dt>
                    <dd>{reserved}</dd>
                </div>
                <div className="held">
                    <dt>Held in carts</dt>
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
