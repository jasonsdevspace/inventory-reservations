import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

/*
 * "Show every query", in the built page with Postgres running in it. Each press sends its own
 * statements to that database, and the log shows what went and what came back, without a word of it
 * reaching a live region.
 */

/**
 * Records each message a screen reader would read as it arrives: the words of every element added
 * inside a live region, one message for each, so the same words added twice are two messages.
 */
const recordMessages = (page: Page) =>
    page.addInitScript(`
        const messages = [];
        const live =
            '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
        new MutationObserver((records) => {
            for (const record of records) {
                const region = record.target.closest?.(live);
                if (!region) continue;
                for (const node of record.addedNodes) {
                    const words = (node.textContent ?? '').replace(/\\s+/g, ' ').trim();
                    if (words !== '') messages.push(words);
                }
            }
        }).observe(document, { childList: true, subtree: true });
        window.messages = messages;
    `);

const messages = (page: Page) => page.evaluate<string[]>('window.messages');

/** The page once Postgres has started and the first item has been read. */
const visit = async (page: Page, path = '.') => {
    await page.goto(path);
    const live = page.getByRole('region', { name: 'Try it yourself' });
    await expect(live.getByRole('region', { name: 'The last item' })).toBeVisible({
        timeout: 60_000,
    });
    return live;
};

const panel = (page: Page) => page.getByRole('region', { name: 'Show every query' });

const openLog = async (page: Page) => {
    await panel(page).getByText('Show every query', { exact: true }).click();
    await expect(
        panel(page).getByText(/^Each button you press in the store sends instructions/)
    ).toBeVisible();
};

/** The store's own list of answers, whose sentences the log repeats inside each press. */
const answers = (live: Locator) => live.getByRole('list', { name: 'Answers' });

const entries = (page: Page) =>
    panel(page).getByRole('list', { name: 'Presses, newest first' }).locator(':scope > li');

/** The summary of each press, without the one inside it that opens every statement. */
const summaries = (page: Page) => entries(page).locator(':scope > details > summary');

/** The blocks of code: a press's main statements, all of them, and the page's latest read. */
const mainIn = (within: Locator) => within.getByRole('region', { name: /^Main statements / });
const everyIn = (within: Locator) => within.getByRole('region', { name: /^Every statement / });
const readIn = (within: Locator) => within.getByRole('region', { name: /^Latest read / });

const showEvery = (entry: Locator) => entry.getByText(/^Show (all \d+|the 1) statement/).click();

for (const { when, before } of [
    { when: 'before the press', before: true },
    { when: 'after it', before: false },
]) {
    test(`puts a refused change in the newest entry, with the log opened ${when}`, async ({
        page,
    }) => {
        const live = await visit(page);
        if (before) await openLog(page);
        await live.getByRole('button', { name: 'Place an order' }).click();
        await expect(answers(live).getByText('Order 1 went through')).toBeVisible();
        const rules = page.getByRole('region', { name: 'Try to break it' });
        await rules.getByText('Try to break it', { exact: true }).click();
        await rules.getByRole('button', { name: 'Change a past entry', exact: true }).click();
        await expect(rules.getByText('Blocked, as it should be.')).toBeVisible();
        if (!before) await openLog(page);

        await expect(entries(page)).toHaveCount(2);
        const newest = entries(page).first();
        // The closed list carries no word of the error, which can sit in a press that succeeded.
        await expect(summaries(page)).toHaveText([
            '2. Change a past entry',
            '1. Place an order, Order 1',
        ]);
        await summaries(page).first().click();
        await expect(newest.locator('p').first()).toHaveText(
            'Blocked, as it should be. Postgres said: permission denied for table reservations'
        );
        await expect(mainIn(newest)).toHaveText(
            'update reservations set quantity = -99\nERROR:  permission denied for table reservations\nSQLSTATE 42501 (insufficient_privilege)'
        );
        await expect(newest.getByText('reservations_app').first()).toBeHidden();
        await showEvery(newest);
        await expect(newest.locator('.dk-note')).toHaveText(
            /^2 statements as reservations_app, the store's login\. Postgres answered .+\.$/
        );
        await expect(everyIn(newest)).toContainText(
            "-- As reservations_app, the store's login\nset role reservations_app\n"
        );
        await expect(everyIn(newest)).toContainText(
            'update reservations set quantity = -99\nERROR:  permission denied for table reservations\nSQLSTATE 42501 (insufficient_privilege)'
        );
    });
}

test('says nothing of its own as it opens, and nothing but the answer as a press goes in', async ({
    page,
}) => {
    await recordMessages(page);
    const live = await visit(page);
    const place = live.getByRole('button', { name: 'Place an order' });
    const free = () => expect(place).not.toHaveAttribute('aria-disabled', 'true');
    const first = 'Success: Order 1 went through, with 1 set aside for it.';
    await place.click();
    await expect.poll(() => messages(page)).toEqual([first]);
    await free();

    await openLog(page);
    await summaries(page).first().click();
    await showEvery(entries(page).first());
    await panel(page).getByText("The page's own reads", { exact: true }).click();
    await expect(panel(page).locator('pre')).toHaveCount(3);
    expect(await messages(page)).toEqual([first]);

    await place.click();
    await expect(entries(page)).toHaveCount(2);
    await expect
        .poll(() => messages(page))
        .toEqual([first, 'Order 2 was refused. None are left to sell.']);
    await free();
    expect(await messages(page)).toHaveLength(2);
    await expect(
        panel(page).locator('[role=status], [role=alert], [role=log], [aria-live]')
    ).toHaveCount(0);
});

test('keeps its order, an open entry and a selection while a cart is reread each second', async ({
    page,
}) => {
    const live = await visit(page);
    await live.getByRole('radio', { name: /^An item in stock/ }).check();
    await live.getByRole('button', { name: 'Place an order' }).click();
    await expect(answers(live).getByText('Order 1 went through')).toBeVisible();
    await live.getByText('More to try', { exact: true }).click();
    await live.getByRole('button', { name: 'Hold it in a cart' }).click();
    const cart = live
        .getByRole('list', { name: 'Open orders and carts' })
        .getByRole('listitem')
        .filter({ hasText: 'Cart 1' });
    await expect(cart).toBeVisible();

    await openLog(page);
    const pressed = ['2. Hold it in a cart, Cart 1', '1. Place an order, Order 1'];
    await expect(summaries(page)).toHaveText(pressed);
    await summaries(page).last().click();
    const reads = panel(page).locator('details').filter({ hasText: "The page's own reads" }).last();
    await reads.locator('summary').click();
    await expect(readIn(reads)).toContainText('begin isolation level repeatable read');
    const times = async () =>
        Number(/done that (\d+) time/.exec((await reads.textContent()) ?? '')?.[1]);
    const held = await times();
    expect(held).toBeGreaterThan(0);
    await readIn(reads).evaluate((block) => {
        const { getSelection } = globalThis as unknown as {
            getSelection: () => { selectAllChildren: (node: unknown) => void };
        };
        getSelection().selectAllChildren(block);
    });
    const selected = () => page.evaluate<string>('String(getSelection())');
    const words = await selected();
    expect(words).toContain('begin isolation level repeatable read');

    // The seconds left on the cart come from each reread, so three fewer is past two of them.
    const seconds = async () =>
        Number(/(\d+) seconds? left/.exec((await cart.textContent()) ?? '')?.[1]);
    const start = await seconds();
    await expect.poll(seconds, { timeout: 20_000 }).toBeLessThanOrEqual(start - 3);

    await expect(summaries(page)).toHaveText(pressed);
    await expect(entries(page).last().locator(':scope > details')).toHaveAttribute('open', '');
    await expect(entries(page).first().locator(':scope > details')).not.toHaveAttribute('open');
    expect(await selected()).toBe(words);
    expect(await times()).toBe(held);

    // A newer press goes in above, and the entry left open is still the one that was opened.
    await live.getByRole('button', { name: 'Place an order' }).click();
    await expect(summaries(page)).toHaveText(['3. Place an order, Order 2', ...pressed]);
    await expect(entries(page).locator('details[open]')).toHaveCount(1);
    await expect(entries(page).last().locator(':scope > details')).toHaveAttribute('open', '');
    expect(await selected()).toBe(words);

    // The rereads went on underneath, and opening the disclosure again shows the latest.
    await reads.locator('summary').click();
    await expect(readIn(reads)).toHaveCount(0);
    await reads.locator('summary').click();
    await expect.poll(times).toBeGreaterThanOrEqual(held + 2);
});

test('lands a link to it on the log, open and focused, and says where to start', async ({
    page,
}) => {
    await visit(page, './#queries');
    await expect(panel(page)).toBeInViewport();
    await expect(panel(page)).toBeFocused();
    await expect(panel(page).locator('details').first()).toHaveAttribute('open', '');
    await expect(panel(page).getByText(/^No presses yet\. Place an order under/)).toBeVisible();
});

/** The live store with one item left, one order through and the next refused. */
const orderTwice = async (page: Page, live: Locator) => {
    const place = live.getByRole('button', { name: 'Place an order' });
    for (const orders of [1, 2]) {
        await place.click();
        await expect(entries(page)).toHaveCount(orders);
        await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    }
};

test("opens a refused order on the page's own refusal, though the database met no error", async ({
    page,
}) => {
    const live = await visit(page, './#queries');
    await orderTwice(page, live);
    await summaries(page).first().click();
    const refused = entries(page).first();
    await expect(refused.locator('p').first()).toHaveText(
        'Order 2 was refused. None are left to sell.'
    );
    await expect(refused.locator('strong')).toHaveCount(0);

    // The housekeeping is one step further in, where every statement is.
    const main = mainIn(refused);
    await expect(main).toContainText(
        "from stock where merchant_id = $1 and sku = $2 for update\n-- with 'acme', 'DEMO-SCARCE'\n-- 1 row came back: "
    );
    await expect(everyIn(refused)).toBeHidden();
    await refused.getByText('Show all 9 statements, with times', { exact: true }).click();
    const every = everyIn(refused);
    for (const housekeeping of [
        'set role reservations_app',
        'begin',
        'select set_config($1, $2, true)',
        'select clock_timestamp() as now',
        'commit',
    ]) {
        await expect(main).not.toContainText(housekeeping);
        await expect(every).toContainText(housekeeping);
    }
    // No statement in either block has an empty line inside it, only one between two.
    for (const block of [main, every]) expect(await block.textContent()).not.toMatch(/\n{3}|\n$/);
});

test('opens a retried order on its success, with the error it met inside, and passes axe', async ({
    page,
}) => {
    const live = await visit(page, './#queries');
    const place = live.getByRole('button', { name: 'Place an order' });
    await place.click();
    await expect(entries(page)).toHaveCount(1);
    await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    await live.getByText('More to try', { exact: true }).click();
    await live.getByRole('button', { name: 'Retry the last order' }).click();
    await expect(entries(page)).toHaveCount(2);
    for (const summary of await summaries(page).all()) await summary.click();
    const retried = entries(page).first();
    await expect(retried.locator('p').first()).toHaveText(
        'Acme Supply Co got Order 1 again with the same receipt. It placed nothing new and gave the first answer back.'
    );
    await expect(mainIn(retried).locator('strong')).toContainText(
        'SQLSTATE 23505 (unique_violation)'
    );
    // The page did answer this press, so nothing outside the code says it failed.
    await expect(retried.getByText(/^(Postgres|The page) said:/)).toHaveCount(0);

    for (const entry of await entries(page).all()) await showEvery(entry);
    await panel(page).getByText("The page's own reads", { exact: true }).click();
    await expect(readIn(panel(page))).toBeVisible();
    // Each name finds one block and no other, by any part of it a visitor might search for.
    await expect(panel(page).locator('pre')).toHaveCount(5);
    for (const name of [
        'Main statements 2. Retry the last order, Order 1',
        'Every statement 2. Retry the last order, Order 1',
        'Main statements 1. Place an order, Order 1',
        'Every statement 1. Place an order, Order 1',
        "Latest read The page's own reads",
    ]) {
        await expect(panel(page).getByRole('region', { name })).toHaveCount(1);
    }
    const results = await new AxeBuilder({ page }).include('#queries').analyze();
    expect(results.violations).toEqual([]);
});

test('scrolls nothing sideways but its own code, at 320 pixels and twice the text size', async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 800 });
    // The browser's own default text size, as a visitor sets it.
    const session = await page.context().newCDPSession(page);
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await visit(page, './#queries');
    const rules = page.getByRole('region', { name: 'Try to break it' });
    await rules.getByText('Try to break it', { exact: true }).click();
    await rules.getByRole('button', { name: /^Write to .+'s history$/ }).click();
    await expect(entries(page)).toHaveCount(1);
    await summaries(page).click();
    await showEvery(entries(page).first());
    await panel(page).getByText("The page's own reads", { exact: true }).click();
    await expect(panel(page).locator('pre')).toHaveCount(3);

    const {
        size,
        past,
        page: across,
    } = await page.evaluate<{
        size: string;
        past: string[];
        page: number;
    }>(`(() => {
        const screen = document.documentElement.clientWidth;
        return {
            size: getComputedStyle(document.documentElement).fontSize,
            past: [...document.querySelectorAll('#queries, #queries *')]
                .filter((each) => !each.parentElement.closest('pre'))
                .filter((each) => each.getBoundingClientRect().right > screen + 1)
                .map((each) => each.tagName),
            page: document.documentElement.scrollWidth - screen,
        };
    })()`);
    expect(size).toBe('32px');
    expect(past).toEqual([]);
    expect(across).toBeLessThanOrEqual(0);
});
