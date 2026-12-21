import { Button, Callout, type CalloutTone, useStatus } from '@jasonsdevspace/design-kit/react';
import { useRef, useState } from 'react';

import { withTenant } from '../../../src/postgres/pool/connection.js';
import { reconcileAll } from '../../../src/postgres/reconcile/reconcile.js';
import { DEMO_MERCHANTS, DEMO_STOCK } from '../../../src/postgres/seed/demo-data.js';
import { createStore } from '../../../src/postgres/store/store.js';
import type { DemoDatabase } from '../db/boot.js';
import { itemName, storeName } from './Demo.js';
import {
    type Answer,
    couldNotRun,
    judgeCheck,
    judgeRefusal,
    judgeUnnamedRead,
    postgresSaid,
    PREFIXES,
    rolesOf,
    spoken,
    sqlSent,
    type Statement,
    timeIn,
    totalMs,
    type Verdict,
    watchedPools,
} from './tries.js';

/** The pools a try runs through, each telling the try's record of every statement it sends. */
type Pools = ReturnType<typeof watchedPools>;

/** What a try returns: its answer, and what the daily check found where it ran. */
interface Result {
    readonly answer: Answer;
    readonly findings?: unknown;
}

/**
 * A way a visitor can try to get past the rules, answered by Postgres itself. Each runs its own SQL
 * through pools of its own, so the record shows that press's statements and no one else's.
 */
interface Attempt {
    readonly key: string;
    readonly title: string;
    readonly button: (merchantId: string) => string;
    readonly explains: string;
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
const otherStore = (merchantId: string) =>
    DEMO_MERCHANTS.find((merchant) => merchant.id !== merchantId)?.id ?? merchantId;

// Postgres's codes for the refusals these rules raise: a missing privilege, and the trigger's own.
const INSUFFICIENT_PRIVILEGE = '42501';
const RAISE_EXCEPTION = 'P0001';

const ATTEMPTS: readonly Attempt[] = [
    {
        key: 'store-edit',
        title: 'Rewrite the history as the store',
        button: () => 'Change a past entry',
        explains:
            'The store connects to the database with a login that may add to the history but never change or delete it.',
        run: ({ app }) =>
            refused(
                app.query('update reservations set quantity = -99'),
                INSUFFICIENT_PRIVILEGE,
                'The change went through.'
            ),
    },
    {
        key: 'owner-edit',
        title: "Rewrite the history as the database's owner",
        button: () => 'Change a past entry as the owner',
        explains:
            'The owner may do anything, so a rule inside the database, called a trigger, refuses the change instead. A mistake is fixed by adding an entry that corrects it.',
        run: ({ owner }) =>
            refused(
                owner.query('update reservations set quantity = -99'),
                RAISE_EXCEPTION,
                'The change went through.'
            ),
    },
    {
        key: 'unnamed-read',
        title: "Peek at every store's stock",
        button: () => 'Read stock without naming a store',
        explains:
            'On every row, the database checks which store the query is for. A query that never says gets nothing back, never everything.',
        run: async ({ app }) => {
            const { rows } = await app.query<{ n: number }>('select count(*)::int as n from stock');
            return { answer: judgeUnnamedRead(rows[0]?.n ?? 0) };
        },
    },
    {
        key: 'other-store',
        title: "Slip an entry into another store's history",
        button: (merchantId) => `Write to ${storeName(otherStore(merchantId))}'s history`,
        explains:
            'Each write first says which store it is for, and the database checks every row against that store, even in a hand-written query.',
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

/** design-kit's tone for each kind of answer. */
const TONES = {
    held: 'success',
    problem: 'danger',
    found: 'warning',
    info: 'info',
} as const satisfies Record<Verdict, CalloutTone>;

/** A card's last answer, what the database did for it, and how many times the card was tried. */
interface Kept {
    readonly answer: Answer;
    readonly statements: readonly Statement[];
    readonly findings?: unknown;
    readonly tries: number;
}

/** A bad entry waiting for its fix, kept with the store and item it went to. */
interface BadEntry {
    readonly merchantId: string;
    readonly sku: string;
}

/** The store's last item, which the live store above leaves alone. */
const lastItem = (merchantId: string) =>
    DEMO_STOCK.filter((row) => row.merchantId === merchantId).at(-1)?.sku ?? 'DEMO-1';

const writeByHand = (owner: Pools['owner'], entry: BadEntry, quantity: number, reason: string) =>
    owner.query(
        `insert into reservations (merchant_id, sku, order_id, quantity, reason)
         values ($1, $2, 'by-hand', $3, $4)`,
        [entry.merchantId, entry.sku, quantity, reason]
    );

/** The daily check, run through the try's own pool, its reads of each item included. */
const dailyCheck = ({ app }: Pools) =>
    reconcileAll(app, createStore(app, 'row_lock'), { policy: { kind: 'strict' } });

export const RulesPanel = ({
    demo,
    merchantId,
    onChange,
}: {
    readonly demo: DemoDatabase;
    readonly merchantId: string;
    readonly onChange: () => Promise<void>;
}) => {
    const say = useStatus();
    // A link to the panel from the page on how it works or the README lands on it open, before
    // anything scrolls, and once a visitor closes it, it stays closed.
    const [open, setOpen] = useState(() => window.location.hash === '#rules');
    const [kept, setKept] = useState<Readonly<Partial<Record<string, Kept>>>>({});
    const tries = useRef(new Map<string, number>());
    const [bad, setBad] = useState<BadEntry | undefined>(undefined);

    /**
     * Runs one try through pools of its own, so its record holds only its own statements, and
     * catches whatever it throws, so no press goes unanswered. The answer is said on the page's
     * status line, where the same words said again are heard again.
     */
    const attempt = async (key: string, work: (pools: Pools) => Promise<Result>) => {
        const pools = watchedPools(demo.db);
        let result: Result;
        try {
            result = await work(pools);
        } catch (error) {
            result = { answer: couldNotRun(error) };
        }
        const count = (tries.current.get(key) ?? 0) + 1;
        tries.current.set(key, count);
        setKept((current) => ({
            ...current,
            [key]: { ...result, statements: [...pools.statements], tries: count },
        }));
        say(spoken(result.answer));
    };

    const writeBad = () =>
        attempt('check', async (pools) => {
            const entry = { merchantId, sku: lastItem(merchantId) };
            await writeByHand(pools.owner, entry, 5, 'order_canceled');
            setBad(entry);
            await onChange();
            return {
                answer: {
                    verdict: 'info',
                    text: `The owner wrote a cancellation of 5 on "${itemName(entry.sku)}", for an order that never reserved any. Run the daily check to see whether it is caught.`,
                },
            };
        });

    const runCheck = () =>
        attempt('check', async (pools) => {
            const findings = await dailyCheck(pools);
            return { answer: judgeCheck(findings.length, false), findings };
        });

    const fix = (entry: BadEntry) =>
        attempt('check', async (pools) => {
            await writeByHand(pools.owner, entry, -5, 'adjustment');
            setBad(undefined);
            await onChange();
            const findings = await dailyCheck(pools);
            return { answer: judgeCheck(findings.length, true), findings };
        });

    return (
        <section className="dk-panel" id="rules" tabIndex={-1} aria-labelledby="rules-title">
            <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
                <summary>
                    <h2 className="dk-panel-title" id="rules-title">
                        Try to break it
                    </h2>
                </summary>
                <p className="dk-note">
                    Each try skips the store&apos;s usual checks and sends its own SQL straight to
                    the database, the way a bug or a hand-written query would.
                </p>
                <div className="dk-sections">
                    {ATTEMPTS.map((each) => (
                        <section key={each.key}>
                            <h3>{each.title}</h3>
                            <div className="dk-actions">
                                <Button
                                    onClick={() =>
                                        void attempt(each.key, (pools) =>
                                            each.run(pools, merchantId)
                                        )
                                    }
                                >
                                    {each.button(merchantId)}
                                </Button>
                            </div>
                            <Answered kept={kept[each.key]} />
                            <p>{each.explains}</p>
                        </section>
                    ))}

                    <section>
                        <h3>Catch a bad entry nobody noticed</h3>
                        {/* The steps stand in their order and never swap under focus, so a
                            keyboard press after the bad entry cannot skip the check. */}
                        <div className="dk-actions">
                            <Button off={bad !== undefined} onClick={() => void writeBad()}>
                                Write a bad entry
                            </Button>
                            <Button onClick={() => void runCheck()}>Run the daily check</Button>
                            <Button
                                off={bad === undefined}
                                onClick={() => {
                                    if (bad) void fix(bad);
                                }}
                            >
                                Fix it with a correcting entry
                            </Button>
                        </div>
                        <Answered kept={kept.check} />
                        <p>
                            The bad entry is a cancellation, written as the owner, for an order that
                            never reserved anything. The daily check compares every item&apos;s
                            history against the rules a correct one keeps. It reports what is wrong
                            and fixes nothing, so a person adds the correcting entry.
                        </p>
                    </section>
                </div>
            </details>
        </section>
    );
};

/**
 * A card's last answer, kept to read at the visitor's own pace, since it is said on the page's
 * status line. What the database did sits in the callout's detail, outside the message.
 */
const Answered = ({ kept }: { readonly kept: Kept | undefined }) => {
    if (!kept) return null;
    const { answer } = kept;
    return (
        <Callout
            tone={TONES[answer.verdict]}
            prefix={PREFIXES[answer.verdict]}
            title={answer.title}
            detail={<Evidence kept={kept} />}
        >
            {answer.text}
        </Callout>
    );
};

/** What the database did for a try, out of the way until someone wants it. */
const Evidence = ({ kept }: { readonly kept: Kept }) => {
    const { statements, tries } = kept;
    const time = timeIn(totalMs(statements));
    return (
        <>
            <p className="dk-note">
                Try {tries}. Postgres answered {time}.
            </p>
            <details>
                <summary>Show what the database did</summary>
                <dl className="dk-terms">
                    <div>
                        <dt>Ran as</dt>
                        {rolesOf(statements).map(({ role, name }) => (
                            <dd key={role}>
                                <code translate="no">{role}</code>, {name}
                            </dd>
                        ))}
                    </div>
                    <div>
                        <dt>SQL sent</dt>
                        <dd>
                            <Code name="SQL sent" text={sqlSent(statements)} />
                        </dd>
                    </div>
                    <div>
                        <dt>Postgres said</dt>
                        <dd>
                            <Code
                                name="Postgres said"
                                text={postgresSaid(statements, kept.findings)}
                            />
                        </dd>
                    </div>
                    <div>
                        <dt>Answered</dt>
                        <dd>
                            On try {tries}, {time}
                        </dd>
                    </div>
                </dl>
            </details>
        </>
    );
};

/** Words that went or came back, as they were, in a block that scrolls by keyboard where wide. */
const Code = ({ name, text }: { readonly name: string; readonly text: string }) => (
    <pre className="dk-code" role="region" aria-label={name} tabIndex={0} translate="no">
        <code>{text}</code>
    </pre>
);
