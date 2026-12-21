import type { HoldReason, LedgerEntry, OrderReason } from '../../../src/domain/types.js';
import { named } from './Demo.js';

const time = (date: Date) =>
    date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** What each kind of entry means for the shopper. The stored reason stays on the row's class. */
const HAPPENED: Readonly<Record<OrderReason | HoldReason, string>> = {
    order_placed: 'Ordered',
    order_shipped: 'Shipped',
    order_canceled: 'Canceled',
    adjustment: 'Corrected by hand',
    hold_placed: 'Held in a cart',
    hold_renewed: 'Cart given more time',
    hold_converted: 'Cart paid for',
    hold_released: 'Cart emptied',
    hold_expired: 'Cart ran out of time',
};

/**
 * The history for one item, newest first, exactly as Postgres holds it.
 *
 * Nothing here is ever edited. Every press adds rows, and the counts at the top are worked out
 * from them on every read, so a visitor sees what the history adds up to without opening it.
 */
export const Ledger = ({
    entries,
    now,
}: {
    readonly entries: readonly LedgerEntry[];
    readonly now: Date;
}) => (
    <details className="ledger">
        <summary>
            <h3 id="ledger-title">The store's history for this item</h3>
        </summary>
        <div className="dk-stack dk-stack-heading">
            <p className="dk-note">
                Lines are only ever added, never changed. Every count for this item is worked out
                from them.
            </p>
            <div
                className="dk-table-scroll"
                role="region"
                aria-labelledby="ledger-title"
                tabIndex={0}
            >
                <table className="dk-table" aria-labelledby="ledger-title">
                    <thead>
                        <tr>
                            <th scope="col" className="dk-table-number">
                                #
                            </th>
                            <th scope="col">What happened</th>
                            <th scope="col">Order or cart</th>
                            <th scope="col" className="dk-table-number">
                                Change
                            </th>
                            <th scope="col">Note</th>
                        </tr>
                    </thead>
                    <tbody>
                        {entries
                            .map((entry, index) => ({ entry, number: index + 1 }))
                            .reverse()
                            .map(({ entry, number }) => {
                                const hold = 'holdId' in entry ? entry : undefined;
                                const note = hold?.expiresAt
                                    ? `${hold.expiresAt <= now ? 'ran out at' : 'runs out at'} ${time(hold.expiresAt)}`
                                    : hold?.orderId
                                      ? `became ${named(hold.orderId)}`
                                      : '';
                                return (
                                    <tr key={number} className={entry.reason}>
                                        <td className="dk-table-number">{number}</td>
                                        <td>{HAPPENED[entry.reason]}</td>
                                        <td>
                                            {named(
                                                'holdId' in entry ? entry.holdId : entry.orderId
                                            )}
                                        </td>
                                        <td
                                            className={`dk-table-number ${entry.quantity < 0 ? 'ledger-minus' : 'ledger-plus'}`}
                                        >
                                            {entry.quantity > 0
                                                ? `+${String(entry.quantity)}`
                                                : entry.quantity}
                                        </td>
                                        <td>{note}</td>
                                    </tr>
                                );
                            })}
                    </tbody>
                </table>
            </div>
        </div>
    </details>
);
