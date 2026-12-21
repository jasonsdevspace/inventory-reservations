import { Button, Callout, type CalloutTone, useStatus } from '@jasonsdevspace/design-kit/react';
import { type ReactNode, useId, useRef, useState } from 'react';

import type { DemoDatabase } from '../db/boot.js';
import {
    type AttemptKey,
    ATTEMPTS,
    type BadEntry,
    fixBadEntry,
    lastItem,
    otherStore,
    type Pools,
    type Result,
    runDailyCheck,
    writeBadEntry,
} from './attempts.js';
import { itemName, storeName } from './Demo.js';
import {
    type Answer,
    COULD_NOT_RUN,
    couldNotRun,
    postgresSaid,
    PREFIXES,
    rolesOf,
    shown,
    spoken,
    sqlSent,
    type Statement,
    timeIn,
    totalMs,
    type Verdict,
    watchedPools,
} from './tries.js';

/** Each try's words: its outcome as a title, its button, given the other store's name, and why. */
const WORDS: Readonly<
    Record<
        AttemptKey,
        {
            readonly title: string;
            readonly button: (otherStore: string) => string;
            readonly explains: string;
        }
    >
> = {
    'store-edit': {
        title: 'Rewrite the history as the store',
        button: () => 'Change a past entry',
        explains:
            'The store connects to the database with a login that may add to the history but never change or delete it.',
    },
    'owner-edit': {
        title: "Rewrite the history as the database's owner",
        button: () => 'Change a past entry as the owner',
        explains:
            'The owner may do anything, so a rule inside the database, called a trigger, refuses the change instead. A mistake is fixed by adding an entry that corrects it.',
    },
    'unnamed-read': {
        title: "Peek at every store's stock",
        button: () => 'Read stock without naming a store',
        explains:
            'On every row, the database checks which store the query is for. A query that never says gets nothing back, never everything.',
    },
    'other-store': {
        title: "Slip an entry into another store's history",
        button: (other) => `Write to ${other}'s history`,
        explains:
            'Each write first says which store it is for, and the database checks every row against that store, even in a hand-written query.',
    },
};

/** The daily check's buttons, in the order they stand. */
const CHECK_WORDS = {
    write: 'Write a bad entry',
    run: 'Run the daily check',
    fix: 'Fix it with a correcting entry',
} as const;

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
     * Runs one try through pools of its own, so its record holds only its own statements, and tells
     * the query log of them under the button's words. It catches whatever the try throws, so no
     * press goes unanswered. The answer is said on the page's status line, where the same words
     * said again are heard again.
     */
    const attempt = async (key: string, title: string, work: (pools: Pools) => Promise<Result>) => {
        let statements: readonly Statement[] = [];
        const result = await demo.log.press<Result>(
            { title, answer: ({ answer }) => shown(answer), failed: COULD_NOT_RUN },
            async (watch) => {
                const pools = watchedPools(demo, watch);
                ({ statements } = pools);
                try {
                    return await work(pools);
                } catch (error) {
                    return { answer: couldNotRun(error) };
                }
            }
        );
        const count = (tries.current.get(key) ?? 0) + 1;
        tries.current.set(key, count);
        setKept((current) => ({
            ...current,
            [key]: { ...result, statements: [...statements], tries: count },
        }));
        say(spoken(result.answer));
    };

    const writeBad = () =>
        attempt('check', CHECK_WORDS.write, async (pools) => {
            const entry = { merchantId, sku: lastItem(merchantId) };
            const result = await writeBadEntry(pools, entry, itemName(entry.sku));
            setBad(entry);
            await onChange();
            return result;
        });

    const fix = (entry: BadEntry) =>
        attempt('check', CHECK_WORDS.fix, async (pools) => {
            const result = await fixBadEntry(pools, entry);
            setBad(undefined);
            await onChange();
            return result;
        });

    return (
        <section className="dk-panel" id="rules" tabIndex={-1} aria-labelledby="rules-title">
            <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
                <summary>
                    <h2 className="dk-panel-title" id="rules-title">
                        Try to break it
                    </h2>
                </summary>
                <div className="dk-stack">
                    <p className="dk-note">
                        Each try skips the store&apos;s usual checks and sends its own SQL straight
                        to the database, the way a bug or a hand-written query would.
                    </p>
                    <div className="dk-sections">
                        {ATTEMPTS.map((each) => {
                            const { title, button, explains } = WORDS[each.key];
                            const pressed = button(storeName(otherStore(merchantId)));
                            return (
                                <Card
                                    key={each.key}
                                    title={title}
                                    kept={kept[each.key]}
                                    explains={explains}
                                >
                                    <Button
                                        onClick={() =>
                                            void attempt(each.key, pressed, (pools) =>
                                                each.run(pools, merchantId)
                                            )
                                        }
                                    >
                                        {pressed}
                                    </Button>
                                </Card>
                            );
                        })}

                        {/* The steps stand in their order and never swap under focus, so a
                            keyboard press after the bad entry cannot skip the check. */}
                        <Card
                            title="Catch a bad entry nobody noticed"
                            kept={kept.check}
                            explains="The bad entry is a cancellation, written as the owner, for an order that never reserved anything. The daily check compares every item's history against the rules a correct one keeps. It reports what is wrong and fixes nothing, so a person adds the correcting entry."
                        >
                            <Button off={bad !== undefined} onClick={() => void writeBad()}>
                                {CHECK_WORDS.write}
                            </Button>
                            <Button
                                onClick={() =>
                                    void attempt('check', CHECK_WORDS.run, runDailyCheck)
                                }
                            >
                                {CHECK_WORDS.run}
                            </Button>
                            <Button
                                off={bad === undefined}
                                onClick={() => {
                                    if (bad) void fix(bad);
                                }}
                            >
                                {CHECK_WORDS.fix}
                            </Button>
                        </Card>
                    </div>
                </div>
            </details>
        </section>
    );
};

/** One try: its outcome as a title, its buttons, its last answer, then why it is answered so. */
const Card = ({
    title,
    kept,
    explains,
    children,
}: {
    readonly title: string;
    readonly kept: Kept | undefined;
    readonly explains: string;
    readonly children: ReactNode;
}) => {
    const headingId = useId();
    return (
        <section>
            <h3 id={headingId}>{title}</h3>
            <div className="dk-actions">{children}</div>
            <Answered kept={kept} headingId={headingId} />
            <p>{explains}</p>
        </section>
    );
};

/**
 * A card's last answer, kept to read at the visitor's own pace, since it is said on the page's
 * status line. What the database did sits in the callout's detail, outside the message.
 */
const Answered = ({
    kept,
    headingId,
}: {
    readonly kept: Kept | undefined;
    readonly headingId: string;
}) => {
    if (!kept) return null;
    const { answer } = kept;
    return (
        <Callout
            tone={TONES[answer.verdict]}
            prefix={PREFIXES[answer.verdict]}
            title={answer.title}
            detail={<Evidence kept={kept} headingId={headingId} />}
        >
            {answer.text}
        </Callout>
    );
};

/**
 * What the database did for a try, out of the way until someone wants it. What Postgres said comes
 * first, since the daily check sends many statements. Each block is named by its term and its
 * card's heading, so the regions of two open records never share a name.
 */
const Evidence = ({ kept, headingId }: { readonly kept: Kept; readonly headingId: string }) => {
    const { statements, tries } = kept;
    const time = timeIn(totalMs(statements));
    const saidId = useId();
    const sentId = useId();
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
                        <dd>
                            The database in this page has one session, so each try starts by
                            choosing who it runs as, with <code translate="no">set role</code> for
                            the store&apos;s login or <code translate="no">reset role</code> for the
                            owner. Outside this demo, the store logs in as{' '}
                            <code translate="no">reservations_app</code> and cannot switch to any
                            other role.
                        </dd>
                    </div>
                    <div>
                        <dt id={saidId}>Postgres said</dt>
                        <dd>
                            <Code
                                labelledBy={`${saidId} ${headingId}`}
                                text={postgresSaid(statements, kept.findings)}
                            />
                        </dd>
                    </div>
                    <div>
                        <dt id={sentId}>SQL sent</dt>
                        <dd>
                            <Code
                                labelledBy={`${sentId} ${headingId}`}
                                text={sqlSent(statements)}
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
const Code = ({ labelledBy, text }: { readonly labelledBy: string; readonly text: string }) => (
    <pre className="dk-code" role="region" aria-labelledby={labelledBy} tabIndex={0} translate="no">
        <code>{text}</code>
    </pre>
);
