import { Fragment, memo, useId, useState, useSyncExternalStore } from 'react';

import { type LoggedPress, type OwnReads, PRESSES_KEPT, type QueryLog } from '../db/query-log.js';
import { faultOf, fullLines, type Lines, mainOf, shortLines } from './queries.js';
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
                        Each button you press in the store sends instructions, called queries, to
                        the database in this page. Open a press to see what it sent and what came
                        back.
                    </p>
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
                    <Reads log={log} />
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
                        The page reads every item in the chosen store when it opens, when you choose
                        a store, after a press that can change an item, and once a second while a
                        cart&apos;s minute runs down on the page. It had done that {held.times}{' '}
                        {held.times === 1 ? 'time' : 'times'} when you opened this, and this is the
                        latest.
                    </p>
                    <Sql
                        label="Latest read"
                        summaryId={summaryId}
                        lines={held.latest.map(fullLines)}
                    />
                </div>
            )}
        </details>
    );
};

/**
 * One press, closed until someone wants it: the answer the page gave, then the statements it was
 * made for, then all of them. Drawn again only when a late statement joins it.
 */
const Entry = memo(({ press }: { readonly press: LoggedPress }) => {
    const summaryId = useId();
    const { number, title, answer, statements } = press;
    const fault = faultOf(press);
    const main = mainOf(statements);
    const total = statements.length;
    return (
        <li>
            <details>
                <summary id={summaryId}>
                    {number}. {title}
                </summary>
                <div className="dk-stack dk-stack-heading">
                    <p>{answer}</p>
                    {fault && <p>{fault}</p>}
                    {main.length > 0 && (
                        <Sql
                            label="Main statements"
                            summaryId={summaryId}
                            lines={main.map(shortLines)}
                        />
                    )}
                    <details>
                        <summary>
                            {total === 1
                                ? 'Show the 1 statement, with its time'
                                : `Show all ${String(total)} statements, with times`}
                        </summary>
                        <div className="dk-stack dk-stack-heading">
                            <p className="dk-note">
                                {total} {total === 1 ? 'statement' : 'statements'} as{' '}
                                {rolesOf(statements).map(({ role, name }, index) => (
                                    <Fragment key={role}>
                                        {index > 0 && ', and as '}
                                        <code translate="no">{role}</code>, {name}
                                    </Fragment>
                                ))}
                                . Postgres answered {timeIn(totalMs(statements))}.
                            </p>
                            <Sql
                                label="Every statement"
                                summaryId={summaryId}
                                lines={statements.map(fullLines)}
                            />
                        </div>
                    </details>
                </div>
            </details>
        </li>
    );
});
Entry.displayName = 'Entry';

/**
 * Statements in the order they went, each with what came back under it. Named by its own label and
 * its summary, so no two blocks in the panel ever share a name.
 */
const Sql = ({
    label,
    summaryId,
    lines,
}: {
    readonly label: string;
    readonly summaryId: string;
    readonly lines: readonly Lines[];
}) => {
    const id = useId();
    return (
        <pre
            className="dk-code"
            id={id}
            role="region"
            aria-label={label}
            aria-labelledby={`${id} ${summaryId}`}
            tabIndex={0}
            translate="no"
        >
            <code>
                {lines.map(({ sent, error, after }, index) => (
                    <Fragment key={index}>
                        {index > 0 && '\n\n'}
                        {sent}
                        {error !== undefined && (
                            <>
                                {'\n'}
                                <strong>{error}</strong>
                            </>
                        )}
                        {after !== undefined && `\n${after}`}
                    </Fragment>
                ))}
            </code>
        </pre>
    );
};
