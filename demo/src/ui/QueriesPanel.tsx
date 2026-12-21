import { Fragment, memo, useId, useState, useSyncExternalStore } from 'react';

import {
    type LoggedPress,
    type LoggedStatement,
    type OwnReads,
    PRESSES_KEPT,
    type QueryLog,
} from '../db/query-log.js';
import { faultOf, linesOf } from './queries.js';
import { rolesOf, timeIn, totalMs } from './tries.js';

/**
 * Every query the page's presses sent, newest press first. Nothing here is a live region, since a
 * press's own answer is what a listener waits for and this is read when they choose to.
 */
export const QueriesPanel = ({ log }: { readonly log: QueryLog }) => {
    const { kept, dropped } = useSyncExternalStore(log.subscribe, log.presses);
    // A link to the panel lands on it open, as a link to "Try to break it" does.
    const [open, setOpen] = useState(() => window.location.hash === '#queries');
    return (
        <section className="dk-panel" id="queries" tabIndex={-1} aria-labelledby="queries-title">
            <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
                <summary>
                    <h2 className="dk-panel-title" id="queries-title">
                        Show every query
                    </h2>
                </summary>
                <div className="dk-stack">
                    <p className="dk-note">
                        A query is one instruction to the database. This lists each press that sent
                        some, newest first, with what it sent and what the database said. "Two
                        shoppers, one item" sends none, and the queries that set the database up are
                        not here.
                    </p>
                    <Reads log={log} />
                    {kept.length === 0 ? (
                        <p>
                            No presses yet. Place an order under "Try it yourself", and what it
                            sends shows here.
                        </p>
                    ) : (
                        <ul
                            className="dk-stack dk-stack-pair"
                            role="list"
                            aria-label="Presses, newest first"
                        >
                            {kept.map((press) => (
                                <Entry key={press.number} press={press} />
                            ))}
                        </ul>
                    )}
                    {dropped > 0 && (
                        <p className="dk-note">
                            The log keeps the newest {PRESSES_KEPT} presses.{' '}
                            {dropped === 1
                                ? '1 older press was dropped.'
                                : `${String(dropped)} older presses were dropped.`}
                        </p>
                    )}
                </div>
            </details>
        </section>
    );
};

/**
 * The reads the page makes to redraw itself, held as they stood when this was opened. One can come
 * every second, and drawing each would take away whatever a visitor had selected.
 */
const Reads = ({ log }: { readonly log: QueryLog }) => {
    const summaryId = useId();
    const [held, setHeld] = useState<OwnReads>();
    return (
        <details
            onToggle={(event) => setHeld(event.currentTarget.open ? log.ownReads() : undefined)}
        >
            <summary id={summaryId}>The page&apos;s own reads</summary>
            {held && held.times > 0 && (
                <div className="dk-stack dk-stack-heading">
                    <p className="dk-note">
                        The page reads every item again after a press that can change one, and once
                        a second while a cart&apos;s minute runs down on the page. It had done that{' '}
                        {held.times} {held.times === 1 ? 'time' : 'times'} when you opened this, and
                        this is the latest.
                    </p>
                    <Sql statements={held.latest} summaryId={summaryId} />
                </div>
            )}
        </details>
    );
};

/** One press, closed until someone wants it. Drawn once, since a press never changes. */
const Entry = memo(({ press }: { readonly press: LoggedPress }) => {
    const summaryId = useId();
    const { number, title, statements } = press;
    const fault = faultOf(press);
    return (
        <li>
            <details>
                <summary id={summaryId}>
                    {number}. {title}
                    {fault && (
                        <>
                            <span className="dk-visually-hidden">,</span>{' '}
                            <span className="dk-badge">{fault.badge}</span>
                        </>
                    )}
                </summary>
                <div className="dk-stack dk-stack-heading">
                    {fault && <p>{fault.says}</p>}
                    <p className="dk-note">
                        {statements.length} {statements.length === 1 ? 'statement' : 'statements'}{' '}
                        as{' '}
                        {rolesOf(statements).map(({ role, name }, index) => (
                            <Fragment key={role}>
                                {index > 0 && ', and as '}
                                <code translate="no">{role}</code>, {name}
                            </Fragment>
                        ))}
                        . Postgres answered {timeIn(totalMs(statements))}.
                    </p>
                    <Sql statements={statements} summaryId={summaryId} />
                </div>
            </details>
        </li>
    );
});
Entry.displayName = 'Entry';

/**
 * Every statement in the order it went, with its answer under it. Named by its own label and its
 * summary, so the regions of two open entries never share a name.
 */
const Sql = ({
    statements,
    summaryId,
}: {
    readonly statements: readonly LoggedStatement[];
    readonly summaryId: string;
}) => {
    const id = useId();
    return (
        <pre
            className="dk-code"
            id={id}
            role="region"
            aria-label="SQL sent"
            aria-labelledby={`${id} ${summaryId}`}
            tabIndex={0}
            translate="no"
        >
            <code>
                {statements.map((statement, index) => {
                    const { sent, error, after } = linesOf(statement);
                    return (
                        <Fragment key={index}>
                            {index > 0 && '\n\n'}
                            {sent}
                            {'\n'}
                            {error !== undefined && (
                                <>
                                    <strong>{error}</strong>
                                    {'\n'}
                                </>
                            )}
                            {after}
                        </Fragment>
                    );
                })}
            </code>
        </pre>
    );
};
