import {
    Button,
    Callout,
    TextareaField,
    useBusy,
    useFormRefusal,
    useKeptFocus,
    useStatus,
} from '@jasonsdevspace/design-kit/react';
import {
    type FormEvent,
    type KeyboardEvent,
    type ReactNode,
    useCallback,
    useEffect,
    useId,
    useRef,
    useState,
} from 'react';

import { APP_ROLE } from '../db/boot.js';
import { createCopy, type Ran } from '../db/copy.js';
import { LONGEST_LOGGED } from '../db/copy-limits.js';
import type { Answered, Refused, Text } from '../db/copy-worker.js';
import type { Sent } from '../db/pglite-pool.js';
import {
    FIRST_ROWS,
    headline,
    notes,
    type Outcome,
    rest,
    spokenOf,
    whichRows,
} from './outcomes.js';
import type { QueryPanelProps } from './QuerySection.js';
import { printed } from './tries.js';

/** The queries to try, the first of which is in the field from the start. */
const EXAMPLES = [
    {
        title: 'See every order',
        text: 'select order_id, sku, quantity\nfrom reservations\norder by id desc',
    },
    {
        title: "Count every store's items",
        text: 'select merchant_id, count(*) as items\nfrom stock\ngroup by merchant_id',
    },
    {
        title: 'Add an order',
        text: "insert into reservations (merchant_id, sku, order_id, quantity, reason)\nvalues (current_setting('app.merchant_id'), 'DEMO-1', 'my-order', -1, 'order_placed')",
    },
    { title: 'Delete the history', text: 'delete from reservations' },
] as const;

const NEEDS = 'Type a query, or choose an example.';
const RUNNING = 'Running your query. It is stopped after 5 seconds.';

/** design-kit's wait before anything says it is busy, so the notice and the button keep one clock. */
const noticeableMs = () => {
    const wait = getComputedStyle(document.documentElement).getPropertyValue('--dk-wait').trim();
    return (Number.parseFloat(wait) || 0) * (wait.endsWith('ms') ? 1 : 1000);
};

/**
 * A run as the query log keeps it: the statement cut to a length, the role the page chose, and what
 * came back as a count or as the error's named fields, never a row.
 */
const logged = (text: string, ran: Ran): Sent => ({
    text: text.length > LONGEST_LOGGED ? `${text.slice(0, LONGEST_LOGGED)}\n-- (cut)` : text,
    role: APP_ROLE,
    typed: true,
    ms: ran.ms,
    ...(ran.kind === 'ended' && { error: new Error(headline(ran)) }),
    ...(ran.kind === 'refused' && { error: replyIn(ran) }),
    ...(ran.kind === 'answered' && {
        ...((ran.columns ?? ran.changed) !== undefined && { count: ran.found }),
        affected: ran.changed,
    }),
});

/** Postgres's reply by its named fields, as the page prints one. */
const replyIn = ({ code, message, detail, hint, where }: Refused) => ({
    code,
    message: message.text,
    ...(detail && { detail: detail.text }),
    ...(hint && { hint: hint.text }),
    ...(where && { where: where.text }),
});

/**
 * What "Write your own query" opens to. A visitor's statement runs in a copy of the store, in a
 * worker that can be ended, and nothing it does reaches the store above.
 */
export const QueryPanel = ({ demo, merchantId, changes }: QueryPanelProps) => {
    const say = useStatus();
    const [copy] = useState(() => createCopy(demo));
    const [text, setText] = useState<string>(EXAMPLES[0].text);
    const [error, setError] = useState<string>();
    // What the visitor had typed when an example took its place.
    const [typed, setTyped] = useState<string>();
    const [running, setRunning] = useState(false);
    const [noticeable, setNoticeable] = useState(false);
    const [last, setLast] = useState<{ readonly run: number; readonly outcome: Outcome }>();
    // How often the store had changed when the copy was taken, while there is a copy.
    const [takenAt, setTakenAt] = useState<number>();
    const [used, setUsed] = useState(false);
    const latest = useRef(changes);
    const field = useRef<HTMLTextAreaElement>(null);
    const runButton = useRef<HTMLButtonElement>(null);
    const busyButton = useBusy<HTMLButtonElement>();
    // The same function on every render, since a new one would start the busy wait over.
    const holdRunButton = useCallback(
        (button: HTMLButtonElement | null) => {
            runButton.current = button;
            return busyButton(button);
        },
        [busyButton]
    );
    const notice = useKeptFocus<HTMLDivElement>(() => runButton.current);
    const [form, refuse] = useFormRefusal<HTMLFormElement>({
        errorWords: { valueMissing: NEEDS },
        invalid: (failures) => setError(failures[0]?.words),
    });

    useEffect(() => {
        latest.current = changes;
    }, [changes]);

    // The worker goes with the panel, or it would run on with nothing left to end it.
    useEffect(() => () => copy.end(), [copy]);

    useEffect(() => {
        if (!running) return undefined;
        const timer = window.setTimeout(() => setNoticeable(true), noticeableMs());
        return () => {
            window.clearTimeout(timer);
            setNoticeable(false);
        };
    }, [running]);

    const show = (outcome: Outcome) => {
        setLast((before) => ({ run: (before?.run ?? 0) + 1, outcome }));
        say(spokenOf(outcome));
    };

    /** Readies the copy first, so the log's press holds the visitor's statement and its time alone. */
    const outcomeOf = async (query: string): Promise<Outcome> => {
        const lost = await copy.ready(APP_ROLE, merchantId);
        if (lost === 'failed') return { kind: 'not-made' };
        if (lost) return { kind: 'ended', by: lost, ms: 0 };
        return demo.log.press<Ran>(
            {
                title: 'Run it, your own query',
                answer: (ran) => `${headline(ran)} It ran in the copy, not in the store.`,
                failed: headline({ kind: 'not-made' }),
            },
            async (watch) => {
                const ran = await copy.run(query);
                watch(logged(query, ran));
                return ran;
            }
        );
    };

    const run = async (event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        if (running) return;
        if (text.trim() === '') {
            setError(NEEDS);
            refuse();
            return;
        }
        setError(undefined);
        setRunning(true);
        setUsed(true);
        // Read before the copy is taken, so a change that lands meanwhile is never missed.
        const taken = copy.state() === 'none' ? latest.current : takenAt;
        const outcome = await outcomeOf(text);
        setTakenAt(copy.state() === 'none' ? undefined : taken);
        setRunning(false);
        show(outcome);
    };

    const runByKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
        if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
        // Enter ends a word being composed, as in Japanese, and must not run it half written.
        if (event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (!running && !event.repeat) event.currentTarget.form?.requestSubmit();
    };

    const reset = () => {
        copy.end();
        setTakenAt(undefined);
        show({ kind: 'reset' });
    };

    const choose = (example: string) => {
        if (text.trim() !== '' && !EXAMPLES.some((each) => each.text === text)) setTyped(text);
        setText(example);
        setError(undefined);
        say('Example put in the field.');
    };

    const putBack = () => {
        if (typed === undefined) return;
        setText(typed);
        setTyped(undefined);
        setError(undefined);
        field.current?.focus();
    };

    return (
        <div className="dk-stack">
            <p className="dk-note">
                Ask the database anything, in its own language, SQL. Your query runs in a copy of
                the store, so nothing you change here shows in the store above.
            </p>
            <form className="dk-stack" ref={form} onSubmit={(event) => void run(event)}>
                {/* No name, so a submit the page did not stop would put no query in the address. */}
                <TextareaField
                    ref={field}
                    label="Your query"
                    hint="One query at a time. Control or Command with Enter runs it."
                    error={error}
                    measure="full"
                    rows={4}
                    required
                    value={text}
                    onChange={(event) => setText(event.target.value)}
                    onKeyDown={runByKey}
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    translate="no"
                />
                <div className="dk-actions">
                    <Button ref={holdRunButton} type="submit" accent busy={running && RUNNING}>
                        Run it
                    </Button>
                    {used && (
                        <Button off={running || takenAt === undefined} onClick={reset}>
                            Reset the copy
                        </Button>
                    )}
                </div>
            </form>
            {takenAt !== undefined && takenAt !== changes && (
                <p className="dk-note">
                    The store above has changed since this copy was made. Reset the copy to see it.
                </p>
            )}
            <details>
                <summary>More queries to try</summary>
                <div className="dk-actions">
                    {EXAMPLES.map((example) => (
                        <Button key={example.title} onClick={() => choose(example.text)}>
                            {example.title}
                        </Button>
                    ))}
                    {typed !== undefined && <Button onClick={putBack}>Put back my query</Button>}
                </div>
            </details>
            {running && noticeable ? (
                <Callout ref={notice} actions={<Button onClick={() => copy.end()}>Stop</Button>}>
                    {RUNNING}
                </Callout>
            ) : (
                last && <Answer key={last.run} outcome={last.outcome} />
            )}
            <details>
                <summary>How the copy works</summary>
                <div className="dk-stack dk-stack-heading">
                    <p>
                        The copy is the store as it stood when you first ran a query. "Reset the
                        copy" takes a new one. Reloading the page brings back the demo&apos;s
                        original data, without your orders.
                    </p>
                    <p>
                        Each query starts as <code translate="no">{APP_ROLE}</code>, the
                        store&apos;s login, for the store chosen above. A query here can switch to
                        another login. The real service cannot.
                    </p>
                    <p>
                        A query is stopped after 5 seconds. An answer holds up to 100 rows, and long
                        values are cut.
                    </p>
                </div>
            </details>
        </div>
    );
};

/** What the last run came to. All of it that a statement can choose is drawn as text. */
const Answer = ({ outcome }: { readonly outcome: Outcome }) => {
    const left = notes(outcome).map((note) => (
        <p key={note} className="dk-note">
            {note}
        </p>
    ));
    if (outcome.kind === 'answered' && outcome.columns?.length && outcome.rows.length > 0) {
        return (
            <Rows answer={outcome} columns={outcome.columns}>
                {left}
            </Rows>
        );
    }
    if (outcome.kind === 'refused') return <Refusal refused={outcome}>{left}</Refusal>;
    const more = rest(outcome);
    const stopped = outcome.kind === 'ended' || outcome.kind === 'not-made';
    return (
        <Callout
            tone={stopped ? 'warning' : 'info'}
            {...(stopped && { title: headline(outcome) })}
            detail={left.length > 0 && left}
        >
            {stopped ? more : [headline(outcome), more].filter(Boolean).join(' ')}
        </Callout>
    );
};

/** Postgres's own words and code, with no verdict, since only the visitor knows what they expected. */
const Refusal = ({
    refused,
    children,
}: {
    readonly refused: Refused;
    readonly children: ReactNode;
}) => {
    const id = useId();
    const { code, message, detail, hint, where } = refused;
    return (
        <Callout
            title={headline(refused)}
            detail={
                <>
                    <p className="dk-note">Error {code}</p>
                    {children}
                    {(detail ?? hint ?? where) && (
                        <details>
                            <summary id={id}>Show the whole error</summary>
                            <pre
                                className="dk-code"
                                role="region"
                                aria-labelledby={id}
                                tabIndex={0}
                                translate="no"
                            >
                                <code>{printed(replyIn(refused))}</code>
                            </pre>
                        </details>
                    )}
                </>
            }
        >
            <span translate="no">
                <Value value={message} />
            </span>
        </Callout>
    );
};

/** The rows, ten at first, in a frame that scrolls by itself where they are wider than the panel. */
const Rows = ({
    answer,
    columns,
    children,
}: {
    readonly answer: Answered;
    readonly columns: NonNullable<Answered['columns']>;
    readonly children: ReactNode;
}) => {
    const id = useId();
    const [all, setAll] = useState(false);
    const { rows, found } = answer;
    const shown = all ? rows : rows.slice(0, FIRST_ROWS);
    const more =
        rows.length === found
            ? `Show all ${String(rows.length)} rows`
            : `Show the first ${String(rows.length)} rows`;
    const kindOf = ({ number }: (typeof columns)[number]) =>
        number ? 'dk-table-number' : undefined;
    return (
        <div className="dk-stack dk-stack-pair">
            <p className="dk-table-title" id={id}>
                {[headline(answer), whichRows(shown.length, found)].filter(Boolean).join(' ')}
            </p>
            <div
                className="dk-table-scroll"
                role="region"
                aria-labelledby={id}
                tabIndex={0}
                translate="no"
            >
                <table className="dk-table" aria-labelledby={id}>
                    <thead>
                        <tr>
                            {columns.map((column, at) => (
                                <th key={at} scope="col" className={kindOf(column)}>
                                    {column.name}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody>
                        {shown.map((values, row) => (
                            <tr key={row}>
                                {columns.map((column, at) => (
                                    <td key={at} className={kindOf(column)}>
                                        <code>
                                            <Value value={values[at] ?? null} />
                                        </code>
                                    </td>
                                ))}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
            {children}
            {rows.length > FIRST_ROWS && (
                <Button text small onClick={() => setAll(!all)}>
                    {all ? `Show the first ${String(FIRST_ROWS)} rows` : more}
                </Button>
            )}
        </div>
    );
};

/** One value as text, saying where it is null or was cut. */
const Value = ({ value }: { readonly value: Text | null }) => {
    if (value === null) return <span className="dk-muted">null</span>;
    if (!value.cut) return value.text;
    return (
        <>
            {value.text} <span className="dk-muted">(cut)</span>
        </>
    );
};
