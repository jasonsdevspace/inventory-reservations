import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

/*
 * "Try to break it", in the built page with Postgres running in it. Nothing is mocked: each try
 * sends its own SQL to that database, and what the page shows of the call is recorded from the
 * call itself.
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

/** The panel once Postgres has started, opened from its summary. */
const openPanel = async (page: Page) => {
    await page.goto('.');
    const rules = page.getByRole('region', { name: 'Try to break it' });
    await expect(rules).toBeVisible({ timeout: 60_000 });
    await rules.getByText('Try to break it', { exact: true }).click();
    return rules;
};

/** A card by its title, the section its heading names. */
const card = (rules: Locator, title: string) =>
    rules.locator('section').filter({ has: rules.page().getByRole('heading', { name: title }) });

/** A time as the record shows it: to a tenth of a millisecond, or too fast for the clock. */
const TIME = /(in \d+\.\d ms|in under 0\.1 ms|faster than this browser's clock can measure)/;

test('keeps the panel behind its summary until it is opened', async ({ page }) => {
    await page.goto('.');
    const rules = page.getByRole('region', { name: 'Try to break it' });
    await expect(rules).toBeVisible({ timeout: 60_000 });
    const change = rules.getByRole('button', { name: 'Change a past entry', exact: true });
    await expect(change).toBeHidden();
    await rules.getByText('Try to break it', { exact: true }).click();
    await expect(change).toBeVisible();
});

for (const { title, button, role, statement, said, code } of [
    {
        title: 'Rewrite the history as the store',
        button: 'Change a past entry',
        role: "reservations_app, the store's login",
        statement: 'set role reservations_app\n-- ',
        said: 'Blocked, as it should be. Postgres said: permission denied for table reservations',
        code: 'SQLSTATE 42501 (insufficient_privilege)',
    },
    {
        title: "Rewrite the history as the database's owner",
        button: 'Change a past entry as the owner',
        role: "postgres, the database's owner",
        statement: 'reset role\n-- ',
        said: 'Blocked, as it should be. Postgres said: reservations is append only, use a compensating entry instead of UPDATE',
        code: 'SQLSTATE P0001 (raise_exception)',
    },
    {
        title: "Peek at every store's stock",
        button: 'Read stock without naming a store',
        role: "reservations_app, the store's login",
        statement: 'select count(*)::int as n from stock\n-- ',
        said: 'Nothing to see, as it should be. The query ran and got back 0 rows of stock.',
        code: '"n": 0',
    },
    {
        title: "Slip an entry into another store's history",
        button: "Write to Globex Corporation's history",
        role: "reservations_app, the store's login",
        statement: "-- $1 = 'globex'\n-- ",
        said: 'Blocked, as it should be. Postgres said: new row violates row-level security policy for table "reservations"',
        code: 'SQLSTATE 42501 (insufficient_privilege)',
    },
]) {
    test(`answers "${title}" as an outcome, said each time, with what the database did`, async ({
        page,
    }) => {
        await recordMessages(page);
        const rules = await openPanel(page);
        const each = card(rules, title);
        const press = each.getByRole('button', { name: button, exact: true });

        // The same answer said twice is heard twice, and the card has no live region of its own.
        await press.click();
        await expect.poll(() => messages(page)).toEqual([said]);
        await expect(each.getByText(/^Try 1\. Postgres answered /)).toBeVisible();
        await press.click();
        await expect.poll(() => messages(page)).toEqual([said, said]);
        await expect(each.getByText(/^Try 2\. Postgres answered /)).toBeVisible();
        await expect(each.locator('[role=status], [role=alert], [aria-live]')).toHaveCount(0);
        await expect(press).toBeFocused();

        // The explanation comes after the answer.
        const answer = each.locator('.dk-callout');
        const explains = each.locator(':scope > p');
        const answerBox = await answer.boundingBox();
        const explainsBox = await explains.boundingBox();
        expect(explainsBox?.y).toBeGreaterThan((answerBox?.y ?? 0) + (answerBox?.height ?? 0) - 1);

        await each.getByText('Show what the database did', { exact: true }).click();
        await expect(each.getByRole('definition').filter({ hasText: role })).toHaveCount(1);
        // The switch of role the SQL opens with is the page's own, and the record says so.
        await expect(
            each
                .getByRole('definition')
                .filter({ hasText: /^The database in this page has one session/ })
        ).toHaveText(
            "The database in this page has one session, so each try starts by choosing who it runs as, with set role for the store's login or reset role for the owner. Outside this demo, the store logs in as reservations_app and cannot switch to any other role."
        );
        await expect(each.getByRole('region', { name: 'SQL sent' })).toContainText(statement);
        await expect(each.getByRole('region', { name: 'Postgres said' })).toContainText(code);
        await expect(each.getByText(/^On try 2, /)).toHaveText(
            new RegExp(`^On try 2, ${TIME.source}$`)
        );
    });
}

test('records the store a write was sent as, from the call that was made', async ({ page }) => {
    const rules = await openPanel(page);
    const each = card(rules, "Slip an entry into another store's history");
    await each.getByRole('button', { name: "Write to Globex Corporation's history" }).click();
    await each.getByText('Show what the database did', { exact: true }).click();
    const sql = each.getByRole('region', { name: 'SQL sent' });
    await expect(sql).toContainText("-- $1 = 'app.merchant_id'\n-- $2 = 'acme'");

    // Chosen as Globex, the same card writes for Globex into Acme's history, and its record says so.
    const live = page.getByRole('region', { name: 'Try it yourself' });
    await live.getByText('More to try', { exact: true }).click();
    await live
        .getByRole('radiogroup', { name: 'Store' })
        .getByRole('radio', { name: 'Globex Corporation' })
        .check();
    await each.getByRole('button', { name: "Write to Acme Supply Co's history" }).click();
    await expect(each.getByText(/^Try 2\. /)).toBeVisible();
    await expect(sql).toContainText("-- $1 = 'app.merchant_id'\n-- $2 = 'globex'");
    await expect(sql).toContainText("-- $1 = 'acme'");
});

test('takes the bad entry, the check and the fix in order by keyboard, with no button renamed', async ({
    page,
}) => {
    await recordMessages(page);
    const rules = await openPanel(page);
    const each = card(rules, 'Catch a bad entry nobody noticed');
    const write = each.getByRole('button', { name: 'Write a bad entry' });
    const check = each.getByRole('button', { name: 'Run the daily check' });
    const fix = each.getByRole('button', { name: 'Fix it with a correcting entry' });
    await expect(fix).toHaveAttribute('aria-disabled', 'true');

    await write.focus();
    await page.keyboard.press('Enter');
    await expect
        .poll(() => messages(page))
        .toEqual([
            'The owner wrote a cancellation of 5 on "A partly ordered item", for an order that never reserved any. Run the daily check to see whether it is caught.',
        ]);
    // Focus stays on the button pressed, which keeps its name, and the next step is the next stop.
    await expect(write).toBeFocused();
    await expect(write).toHaveAttribute('aria-disabled', 'true');
    await expect(fix).not.toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Tab');
    await expect(check).toBeFocused();
    await page.keyboard.press('Enter');
    await expect
        .poll(async () => (await messages(page)).at(-1))
        .toBe(
            'Found: A bad entry in the history. The check fixed nothing, so a person decides the fix.'
        );
    await page.keyboard.press('Tab');
    await expect(fix).toBeFocused();
    await page.keyboard.press('Enter');
    await expect
        .poll(async () => (await messages(page)).at(-1))
        .toBe(
            'Fixed, and the check found nothing wrong. The owner wrote the correcting entry, then the check ran.'
        );
    await expect(each.getByText(/^Try 3\. Postgres answered /)).toBeVisible();
    await expect(fix).toHaveAttribute('aria-disabled', 'true');
    await expect(write).not.toHaveAttribute('aria-disabled', 'true');
});

test('fixes a bad entry in the store it was written to, not the one chosen since', async ({
    page,
}) => {
    const rules = await openPanel(page);
    const each = card(rules, 'Catch a bad entry nobody noticed');
    const live = page.getByRole('region', { name: 'Try it yourself' });
    const item = (name: RegExp) =>
        live.getByRole('radiogroup', { name: 'Choose an item' }).getByRole('radio', { name });
    const store = (name: string) =>
        live.getByRole('radiogroup', { name: 'Store' }).getByRole('radio', { name });

    await expect(item(/^A partly ordered item\s*,\s*7 available/)).toBeVisible();
    await each.getByRole('button', { name: 'Write a bad entry' }).click();
    await expect(item(/^A partly ordered item\s*,\s*12 available/)).toBeVisible();

    await live.getByText('More to try', { exact: true }).click();
    await store('Globex Corporation').check();
    await expect(item(/^An item in stock\s*,\s*11 available of 11/)).toBeChecked();
    await each.getByRole('button', { name: 'Fix it with a correcting entry' }).click();
    await expect(each.getByText('Fixed, and the check found nothing wrong.')).toBeVisible();
    await expect(item(/^An item in stock\s*,\s*11 available of 11/)).toBeVisible();

    await store('Acme Supply Co').check();
    await expect(item(/^A partly ordered item\s*,\s*7 available/)).toBeVisible();
});

test('names every record of what the database did apart, with no audit findings', async ({
    page,
}) => {
    const rules = await openPanel(page);
    for (const [title, button] of [
        ['Rewrite the history as the store', 'Change a past entry'],
        ["Peek at every store's stock", 'Read stock without naming a store'],
    ] as const) {
        const each = card(rules, title);
        await each.getByRole('button', { name: button, exact: true }).click();
        await each.getByText('Show what the database did', { exact: true }).click();
    }
    const results = await new AxeBuilder({ page }).include('#rules').analyze();
    expect(results.violations).toEqual([]);

    // Each block is named by its term and its card, so no two regions share a name.
    for (const title of ['Rewrite the history as the store', "Peek at every store's stock"]) {
        const each = card(rules, title);
        await expect(each.getByRole('region', { name: `SQL sent ${title}` })).toBeVisible();
        await expect(each.getByRole('region', { name: `Postgres said ${title}` })).toBeVisible();
    }
});

/*
 * The hint and the cards sit in the panel's flow, a step apart, as "More to try" spaces its own
 * contents, and never at the browser's own margin for a paragraph.
 */
test('spaces the opened panel by the flow step, as "More to try" is spaced', async ({ page }) => {
    const rules = await openPanel(page);
    const live = page.getByRole('region', { name: 'Try it yourself' });
    await live.getByText('More to try', { exact: true }).click();
    // The step "More to try" puts between its first two parts, as design-kit's stack sets it.
    const step = await page.evaluate<number>(`(() => {
        const [first, second] = document.querySelector('#live details > .dk-stack').children;
        return second.getBoundingClientRect().top - first.getBoundingClientRect().bottom;
    })()`);
    expect(step).toBeGreaterThan(0);
    const hint = await rules.locator('.dk-note').first().boundingBox();
    const cards = await rules.locator('.dk-sections').boundingBox();
    const gap = (cards?.y ?? 0) - ((hint?.y ?? 0) + (hint?.height ?? 0));
    expect(Math.abs(gap - step)).toBeLessThan(1);
});
