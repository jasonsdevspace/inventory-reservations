import { Button, Callout, useFocusAfterDraw } from '@jasonsdevspace/design-kit/react';
import { useRef, useState } from 'react';

import { REPO_URL } from './Portfolio.js';
import { type Buyer, type BuyerState, RACES, type Strategy } from './race-script.js';

const STRATEGIES: readonly { id: Strategy; name: string; summary: string }[] = [
    { id: 'none', name: 'No protection', summary: 'Kept in the service to prove the bug is real.' },
    {
        id: 'row_lock',
        name: 'Row lock',
        summary: 'The default. Orders for a product wait in line.',
    },
    {
        id: 'serializable',
        name: 'Serializable',
        summary: 'Nothing waits. Postgres aborts the loser, and the store retries it.',
    },
];

const describeState = (state: BuyerState): string => {
    switch (state.kind) {
        case 'idle':
            return 'Has not started';
        case 'reading':
            return `Sees ${state.sees} available`;
        case 'waiting':
            return 'Waiting for the lock';
        case 'committed':
            return 'Order placed';
        case 'aborted':
            return 'Aborted by Postgres';
        case 'refused':
            return state.rejection.kind === 'insufficient_salable'
                ? `Refused: ${state.rejection.available} available`
                : 'Refused';
    }
};

/**
 * Two buyers, one unit, one step at a time, under each strategy.
 *
 * Needs no database, so it renders while Postgres is still starting.
 */
export const Race = () => {
    const [strategy, setStrategy] = useState<Strategy>('none');
    const [index, setIndex] = useState(0);
    const race = RACES[strategy];
    const step = race.steps[index];
    const last = race.steps.length - 1;
    const finished = index === last;
    const startOver = useRef<HTMLButtonElement>(null);
    const nextStep = useRef<HTMLButtonElement>(null);
    const focusAfterDraw = useFocusAfterDraw();

    const choose = (next: Strategy) => {
        setStrategy(next);
        setIndex(0);
    };

    // The last step marks "Next step" off, so focus goes on to "Start over", where the visitor
    // carries on. The verdict is a live callout, which is never given focus.
    const advance = () => {
        const next = index + 1;
        setIndex(next);
        if (next === last) focusAfterDraw(() => startOver.current);
    };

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
                Two buyers, one unit
            </h2>
            <p className="dk-note">
                The whole service exists for this moment. Press a strategy and step through what
                each buyer's transaction does. Every decision is made by the service's own code,
                from exactly what that buyer read.
            </p>

            <div className="dk-actions" role="group" aria-label="Concurrency strategy">
                {STRATEGIES.map((option) => (
                    <Button
                        key={option.id}
                        pressed={option.id === strategy}
                        onClick={() => choose(option.id)}
                    >
                        {option.name}
                    </Button>
                ))}
            </div>
            <p className="dk-note">
                {STRATEGIES.find((option) => option.id === strategy)?.summary}
            </p>

            <div className="lanes">
                {(['A', 'B'] as const satisfies readonly Buyer[]).map((buyer) => (
                    <div
                        key={buyer}
                        className={`lane ${step.buyers[buyer].kind}${step.actor === buyer ? ' active' : ''}`}
                    >
                        <h3>Buyer {buyer}</h3>
                        <p>{describeState(step.buyers[buyer])}</p>
                    </div>
                ))}
                <div className="lane ledger-lane">
                    <h3>The ledger</h3>
                    {step.ledger.length === 0 ? (
                        <p>No entries yet</p>
                    ) : (
                        <ul>
                            {step.ledger.map((entry, position) => (
                                <li key={position}>
                                    <code>
                                        {'orderId' in entry ? entry.orderId : ''} {entry.quantity}
                                    </code>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
            </div>

            <div className="step" aria-live="polite">
                <p className="dk-note">
                    Step {index + 1} of {race.steps.length}, buyer {step.actor}
                </p>
                <p>{step.says}</p>
                <pre>{step.sql}</pre>
            </div>

            {finished &&
                (race.accepted > 1 ? (
                    <Callout tone="danger" live="status">
                        Oversold. {race.accepted} orders were accepted for one unit, and available
                        stock is now {race.finalAvailable}.
                    </Callout>
                ) : (
                    <Callout tone="success" live="status">
                        Sold exactly once. One order was accepted and the other buyer was told
                        nothing is left.
                    </Callout>
                ))}

            <div className="dk-actions">
                <Button off={index === 0} onClick={() => goTo(index - 1)}>
                    Back
                </Button>
                <Button ref={nextStep} off={finished} onClick={advance}>
                    Next step
                </Button>
                <Button ref={startOver} off={index === 0} onClick={() => goTo(0)}>
                    Start over
                </Button>
            </div>

            <p className="dk-note">
                Postgres in this page has a single connection, so this walks through the race rather
                than running it. The real race runs against Postgres in the{' '}
                <a href={`${REPO_URL}/blob/main/src/postgres/store/store.test.ts`}>test suite</a> on
                every change, twelve buyers at once, with a guard that fails if the unprotected
                strategy ever stops overselling.
            </p>
        </section>
    );
};
