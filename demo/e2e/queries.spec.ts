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
    await expect(panel(page).getByText(/^A query is one instruction/)).toBeVisible();
};

const entries = (page: Page) =>
    panel(page).getByRole('list', { name: 'Presses, newest first' }).locator(':scope > li');

const sqlIn = (within: Locator) => within.getByRole('region', { name: 'SQL sent' });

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
        await expect(live.getByText('Order 1 went through')).toBeVisible();
        const rules = page.getByRole('region', { name: 'Try to break it' });
        await rules.getByText('Try to break it', { exact: true }).click();
        await rules.getByRole('button', { name: 'Change a past entry', exact: true }).click();
        await expect(rules.getByText('Blocked, as it should be.')).toBeVisible();
        if (!before) await openLog(page);

        await expect(entries(page)).toHaveCount(2);
        const newest = entries(page).first();
        const summary = newest.locator('summary');
        await expect(summary).toHaveText('2. Change a past entry, Error 42501');
        await expect(entries(page).last().locator('summary')).toHaveText(
            '1. Place an order, Order 1'
        );
        await summary.click();
        await expect(
            newest.getByText('Postgres said: permission denied for table reservations')
        ).toBeVisible();
        await expect(newest.locator('.dk-note')).toHaveText(
            /^2 statements as reservations_app, the store's login\. Postgres answered .+\.$/
        );
        await expect(sqlIn(newest)).toContainText(
            "-- As reservations_app, the store's login\nset role reservations_app\n-- "
        );
        await expect(sqlIn(newest)).toContainText(
            'update reservations set quantity = -99\nERROR:  permission denied for table reservations\nSQLSTATE 42501 (insufficient_privilege)\n-- '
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
    await entries(page).first().locator('summary').click();
    await panel(page).getByText("The page's own reads", { exact: true }).click();
    await expect(sqlIn(panel(page))).toHaveCount(2);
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
    await expect(live.getByText('Order 1 went through')).toBeVisible();
    await live.getByText('More to try', { exact: true }).click();
    await live.getByRole('button', { name: 'Hold it in a cart' }).click();
    const cart = live
        .getByRole('list', { name: 'Open orders and carts' })
        .getByRole('listitem')
        .filter({ hasText: 'Cart 1' });
    await expect(cart).toBeVisible();

    await openLog(page);
    const summaries = entries(page).locator('summary');
    const pressed = ['2. Hold it in a cart, Cart 1', '1. Place an order, Order 1'];
    await expect(summaries).toHaveText(pressed);
    await summaries.last().click();
    const reads = panel(page).locator('details').filter({ hasText: "The page's own reads" }).last();
    await reads.locator('summary').click();
    await expect(sqlIn(reads)).toContainText('begin isolation level repeatable read');
    const times = async () =>
        Number(/done that (\d+) time/.exec((await reads.textContent()) ?? '')?.[1]);
    const held = await times();
    expect(held).toBeGreaterThan(0);
    await sqlIn(reads).evaluate((block) => {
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

    await expect(summaries).toHaveText(pressed);
    await expect(entries(page).last().locator('details')).toHaveAttribute('open', '');
    await expect(entries(page).first().locator('details')).not.toHaveAttribute('open');
    expect(await selected()).toBe(words);
    expect(await times()).toBe(held);

    // A newer press goes in above, and the entry left open is still the one that was opened.
    await live.getByRole('button', { name: 'Place an order' }).click();
    await expect(summaries).toHaveText(['3. Place an order, Order 2', ...pressed]);
    await expect(entries(page).locator('details[open]')).toHaveCount(1);
    await expect(entries(page).last().locator('details')).toHaveAttribute('open', '');
    expect(await selected()).toBe(words);

    // The rereads went on underneath, and opening the disclosure again shows the latest.
    await reads.locator('summary').click();
    await expect(sqlIn(reads)).toHaveCount(0);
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

test('passes axe with entries open, and names every block apart', async ({ page }) => {
    const live = await visit(page, './#queries');
    const place = live.getByRole('button', { name: 'Place an order' });
    await place.click();
    await expect(entries(page)).toHaveCount(1);
    await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    await live.getByText('More to try', { exact: true }).click();
    await live.getByRole('button', { name: 'Retry the last order' }).click();
    await expect(entries(page)).toHaveCount(2);
    for (const summary of await entries(page).locator('summary').all()) await summary.click();
    await panel(page).getByText("The page's own reads", { exact: true }).click();

    // A retry meets the receipt it sent before, so it shows an error though the store answers it.
    const names = [
        /^SQL sent 2\. Retry the last order, Order 1\s*, Error 23505$/,
        /^SQL sent 1\. Place an order, Order 1$/,
        /^SQL sent The page's own reads$/,
    ];
    for (const name of names) {
        await expect(panel(page).getByRole('region', { name })).toBeVisible();
    }
    await expect(entries(page).first().getByRole('region')).toContainText(
        'SQLSTATE 23505 (unique_violation)'
    );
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
    await entries(page).locator('summary').click();
    await panel(page).getByText("The page's own reads", { exact: true }).click();
    await expect(sqlIn(panel(page))).toHaveCount(2);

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
