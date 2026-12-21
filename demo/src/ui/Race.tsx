import { Button, Callout, ChoiceField, useFocusAfterDraw } from '@jasonsdevspace/design-kit/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { REPO_URL } from './Portfolio.js';
import { type Buyer, type BuyerState, RACES, type Step, type Strategy } from './race-script.js';

/** The two protections, which "Compare another approach" picks between. */
type Protection = Exclude<Strategy, 'none'>;

const SHOPPERS = ['A', 'B'] as const satisfies readonly Buyer[];

const describeState = (state: BuyerState): string => {
    switch (state.kind) {
        case 'idle':
            return 'Has not started';
        case 'reading':
            return `Sees ${String(state.sees)} left`;
        case 'waiting':
            return 'Waiting in line';
        case 'committed':
            return 'Order placed';
        case 'aborted':
            return 'Order stopped';
        case 'refused':
            return state.rejection.kind === 'insufficient_salable' ? 'Told it is gone' : 'Told no';
    }
};

/** A ledger entry in words, such as "Shopper A, -1", from the order it belongs to. */
const describeEntry = (orderId: string, quantity: number) =>
    `Shopper ${orderId.replace(/^order-/, '')}, ${String(quantity)}`;

const stepCount = (step: Step, index: number, total: number) =>
    `Step ${String(index + 1)} of ${String(total)}, shopper ${step.actor}`;

/** What the race says when it ends, with the figures the race computed. */
const verdictOf = (strategy: Strategy) => {
    const race = RACES[strategy];
    return race.accepted > 1
        ? {
              tone: 'danger' as const,
              word: 'Error:',
              says: `Sold twice. The store took ${String(race.accepted)} orders for 1 item, so its stock now stands at ${String(race.finalAvailable)}. One shopper was promised an item that does not exist.`,
          }
        : {
              tone: 'success' as const,
              word: 'Success:',
              says: 'Sold once. One shopper got the item, and the other was told it is gone.',
          };
};

const VERDICTS = [verdictOf('none'), verdictOf('row_lock')];
// Step 1's words are never the longest of the three races, so the steps after it are the ones whose
// room is kept, and step 1's count is on the page once.
const ALL_STEPS = Object.values(RACES).flatMap((race) =>
    race.steps
        .map((step, index) => ({ step, index, total: race.steps.length }))
        .filter(({ index }) => index > 0)
);
const ALL_SQL = [
    ...new Set(Object.values(RACES).flatMap((race) => race.steps.map((step) => step.sql))),
];
const FULL_LEDGER = RACES.none.steps.at(-1)?.ledger ?? [];
const ALL_STATES = [
    ...new Set(
        Object.values(RACES).flatMap((race) =>
            race.steps.flatMap((step) =>
                SHOPPERS.map((shopper) => describeState(step.buyers[shopper]))
            )
        )
    ),
];

/**
 * A copy that keeps the room of a part that changes, hidden and inert, as design-kit's
 * `dk-room-copy` is written. Each copy stands in the same grid cell as the part, so the cell is as
 * tall as the tallest of them at every width and text size, and nothing below moves as the part
 * changes.
 */
const RoomCopy = ({ children }: { readonly children: ReactNode }) => (
    <div className="dk-room-copy" aria-hidden="true" inert>
        {children}
    </div>
);

const LedgerLines = ({ entries }: { readonly entries: Step['ledger'] }) =>
    entries.length === 0 ? (
        <p>Each order adds a line here.</p>
    ) : (
        <ul>
            {entries.map((entry, position) => (
                <li key={position}>
                    {describeEntry('orderId' in entry ? entry.orderId : '', entry.quantity)}
                </li>
            ))}
        </ul>
    );

/**
 * Two shoppers, one item, one step at a time, without protection and with it.
 *
 * Needs no database, so it renders while Postgres is still starting.
 */
export const Race = () => {
    const [guarded, setGuarded] = useState(false);
    const [protection, setProtection] = useState<Protection>('row_lock');
    const [index, setIndex] = useState(0);
    const strategy: Strategy = guarded ? protection : 'none';
    const race = RACES[strategy];
    const step = race.steps[index];
    const last = race.steps.length - 1;
    const finished = index === last;
    const verdict = verdictOf(strategy);
    const startOver = useRef<HTMLButtonElement>(null);
    const nextStep = useRef<HTMLButtonElement>(null);
    const result = useRef<HTMLDivElement>(null);
    const reveal = useRef(false);
    const focusAfterDraw = useFocusAfterDraw();

    // "With protection" runs the protection last picked, so the choice inside "Compare another
    // approach" always shows what runs, and none of it is checked while nothing protects the race.
    const choose = (on: boolean, picked: Protection = protection) => {
        setGuarded(on);
        setProtection(picked);
        setIndex(0);
    };

    // The last step marks "Next step" off, so focus goes on to "Start over", where the visitor
    // carries on. The verdict is a live callout, which is never given focus. Focus lands without
    // scrolling, since the page scrolls once itself, below.
    const advance = () => {
        const next = index + 1;
        setIndex(next);
        if (next === last) {
            reveal.current = true;
            focusAfterDraw(() => startOver.current, { preventScroll: true });
        }
    };

    // The result's place sits under "Start over" and keeps its room from step 1, so its height is
    // known before the words go in. Both are brought into view where they fit on the screen. Where
    // they do not, "Start over" goes to the top of the screen, so focus stays in sight with as much
    // of the result under it as the screen holds.
    useEffect(() => {
        if (!reveal.current) return;
        reveal.current = false;
        const button = startOver.current;
        const place = result.current;
        if (!button || !place) return;
        const room = window.visualViewport?.height ?? window.innerHeight;
        const span = place.getBoundingClientRect().bottom - button.getBoundingClientRect().top;
        if (span <= room) {
            button.scrollIntoView({ block: 'nearest' });
            place.scrollIntoView({ block: 'nearest' });
        } else {
            // By whole pixels, so a fraction of layout never leaves its top edge just off screen.
            window.scrollBy({ top: Math.floor(button.getBoundingClientRect().top) });
        }
    }, [index]);

    // Step 1 marks "Back" and "Start over" off, so a press that returns there sends focus on to
    // "Next step" rather than leaving it on a control that is off.
    const goTo = (target: number) => {
        setIndex(target);
        if (target === 0) focusAfterDraw(() => nextStep.current);
    };

    if (!step) return null;

    return (
        <section className="dk-panel" id="race" tabIndex={-1} aria-labelledby="race-title">
            <h2 className="dk-panel-title" id="race-title">
                Two shoppers, one item
            </h2>
            <p className="dk-note">
                Both shoppers order the last item at the same moment. Press "Next step" to see what
                the store's own code decides.
            </p>

            <ChoiceField
                label="How the store takes orders"
                name="race-guard"
                choices={[
                    {
                        value: 'none',
                        label: 'Without protection',
                        hint: 'so both shoppers can be told yes',
                        checked: !guarded,
                        onChange: () => choose(false),
                    },
                    {
                        value: 'guarded',
                        label: 'With protection',
                        hint: 'so exactly one shopper gets the item',
                        checked: guarded,
                        onChange: () => choose(true),
                    },
                ]}
            />

            <div className="lanes">
                {SHOPPERS.map((shopper) => (
                    <div
                        key={shopper}
                        className={`lane ${step.buyers[shopper].kind}${step.actor === shopper ? ' active' : ''}`}
                    >
                        <h3>Shopper {shopper}</h3>
                        <div className="race-held">
                            {ALL_STATES.map((state) => (
                                <RoomCopy key={state}>
                                    <p>{state}</p>
                                </RoomCopy>
                            ))}
                            <p>{describeState(step.buyers[shopper])}</p>
                        </div>
                    </div>
                ))}
                <div className="lane ledger-lane">
                    <h3>The ledger</h3>
                    <div className="race-held">
                        <RoomCopy>
                            <LedgerLines entries={[]} />
                        </RoomCopy>
                        <RoomCopy>
                            <LedgerLines entries={FULL_LEDGER} />
                        </RoomCopy>
                        <LedgerLines entries={step.ledger} />
                    </div>
                </div>
            </div>

            <div className="race-held">
                {ALL_STEPS.map(({ step: copy, index: at, total }, position) => (
                    <RoomCopy key={position}>
                        <div className="step-words">
                            <p className="dk-note">{stepCount(copy, at, total)}</p>
                            <p>{copy.says}</p>
                        </div>
                    </RoomCopy>
                ))}
                <div className="step-words" aria-live="polite">
                    <p className="dk-note">{stepCount(step, index, race.steps.length)}</p>
                    <p>{step.says}</p>
                </div>
            </div>

            <details>
                <summary>Show the database steps</summary>
                <div className="dk-stack dk-stack-heading">
                    <p className="dk-note">
                        What would pass between a store and its database at this step, in short. The
                        race itself sends nothing.
                    </p>
                    <div className="race-held">
                        {ALL_SQL.map((sql) => (
                            <RoomCopy key={sql}>
                                <pre className="dk-code">
                                    <code>{sql}</code>
                                </pre>
                            </RoomCopy>
                        ))}
                        <pre
                            className="dk-code"
                            role="region"
                            aria-label="Database steps"
                            tabIndex={0}
                            translate="no"
                        >
                            <code>{step.sql}</code>
                        </pre>
                    </div>
                </div>
            </details>

            <div className="dk-actions">
                <Button off={index === 0} onClick={() => goTo(index - 1)}>
                    Back
                </Button>
                <Button ref={nextStep} accent off={finished} onClick={advance}>
                    Next step
                </Button>
                <Button ref={startOver} off={index === 0} onClick={() => goTo(0)}>
                    Start over
                </Button>
            </div>

            <div className="race-held race-result" ref={result}>
                {VERDICTS.map(({ tone, word, says }) => (
                    <RoomCopy key={tone}>
                        <div className={`dk-callout dk-callout-${tone}`}>
                            <div className="dk-callout-body">
                                <span className="dk-visually-hidden">{word}</span> {says}
                            </div>
                        </div>
                    </RoomCopy>
                ))}
                {finished ? (
                    <Callout tone={verdict.tone} live="status">
                        {verdict.says}
                    </Callout>
                ) : (
                    <p className="race-prompt">The result shows here after the last step.</p>
                )}
            </div>

            <details>
                <summary>Compare another approach</summary>
                <ChoiceField
                    label="How the protection works"
                    name="race-protection"
                    choices={[
                        {
                            value: 'row_lock',
                            label: 'Take turns',
                            hint: "with a row lock, the store's default, so orders wait in line",
                            checked: guarded && protection === 'row_lock',
                            onChange: () => choose(true, 'row_lock'),
                        },
                        {
                            value: 'serializable',
                            label: 'Retry on a clash',
                            hint: "with serializable, the database's strictest setting, so nothing waits and the store tries the stopped order again",
                            checked: guarded && protection === 'serializable',
                            onChange: () => choose(true, 'serializable'),
                        },
                    ]}
                />
            </details>

            <p className="dk-note">
                The race sends nothing to the database in this page, which does one thing at a time
                and could not take two orders at once. So the race goes one step at a time, and the
                store's own code decides each order. The full race runs in the{' '}
                <a href={`${REPO_URL}/blob/main/src/postgres/store/store.test.ts`}>tests</a> on
                every change, with twelve shoppers at once against a real database. The tests also
                fail if the store without protection ever stops selling twice, which shows they can
                still catch the problem.
            </p>
        </section>
    );
};
