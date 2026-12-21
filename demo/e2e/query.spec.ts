import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

import { messages, recordMessages } from './messages.js';

/*
 * "Write your own query", in the built page. A visitor's statement runs on Postgres in a worker, on
 * a copy of the live store, and the page can end that worker at any moment.
 */

const ENDLESS = 'do $$ begin loop end loop; end $$';
const GONE =
    'Any changes you made in the copy are gone. Your next query runs in a fresh copy of the store. The store above is untouched.';
const RUNNING = 'Running your query. If it takes longer than 5 seconds, it is stopped.';
const CHANGED = 'The store above has changed since this copy was made. Reset the copy to see it.';

const panel = (page: Page) => page.getByRole('region', { name: 'Write your own query' });
const live = (page: Page) => page.getByRole('region', { name: 'Try it yourself' });
const field = (page: Page) => panel(page).getByRole('textbox', { name: 'Your query' });
const button = (page: Page, name: string) => panel(page).getByRole('button', { name, exact: true });
const table = (page: Page) => panel(page).getByRole('table');

/** The page on the panel, open, once it has arrived. */
const visit = async (page: Page, path = './#query') => {
    await page.goto(path);
    await expect(button(page, 'Run it')).toBeVisible({ timeout: 60_000 });
};

/** The answer on show, by words in it, and never the statement in the field. */
const answer = (page: Page, says: string | RegExp) =>
    panel(page).locator('.dk-callout, .dk-table-title').filter({ hasText: says });

/** Runs a statement, or what the field holds, and waits for what the page then says of it. */
const run = async (page: Page, says: string | RegExp, text?: string) => {
    if (text !== undefined) await field(page).fill(text);
    await button(page, 'Run it').click();
    await expect(answer(page, says)).toBeVisible({ timeout: 20_000 });
    await expect(button(page, 'Run it')).not.toHaveAttribute('aria-disabled', 'true');
};

/** Places an order for the last item in the live store, and waits for its answer. */
const placeOrder = async (page: Page, says: string | RegExp) => {
    const place = live(page).getByRole('button', { name: 'Place an order' });
    await place.click();
    await expect(live(page).getByRole('list', { name: 'Answers' }).getByText(says)).toBeVisible();
    await expect(place).not.toHaveAttribute('aria-disabled', 'true');
};

test('asks for no code until the panel is opened, and none of the database until a query is run', async ({
    page,
}) => {
    const asked: string[] = [];
    page.on('request', (request) => {
        const [name] = /(QueryPanel|copy-worker)/.exec(request.url()) ?? [];
        if (name) asked.push(name);
    });
    await page.goto('.');
    await expect(live(page).getByRole('region', { name: 'The last item' })).toBeVisible({
        timeout: 60_000,
    });
    await placeOrder(page, /^Success: Order 1 went through/);
    expect(asked).toEqual([]);

    await panel(page).getByText('Write your own query', { exact: true }).click();
    await expect(button(page, 'Run it')).toBeVisible();
    expect(asked).toEqual(['QueryPanel']);
    expect(page.workers()).toHaveLength(0);

    await run(page, 'Your query found 2 rows.');
    expect(asked).toEqual(['QueryPanel', 'copy-worker']);
    expect(page.workers()).toHaveLength(1);
});

test('says so when the panel cannot load, with the store still working', async ({ page }) => {
    await recordMessages(page);
    await page.route('**/QueryPanel-*.js', (route) => route.abort('connectionreset'));
    await page.goto('./#query');
    const lost =
        'This panel could not load. Check your connection, then reload the page. Reloading clears the orders you placed.';
    await expect(panel(page).getByText(lost)).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => messages(page)).toEqual([lost]);
    await placeOrder(page, /^Success: Order 1 went through/);
});

test("says so when the copy's code cannot load, and makes the copy on the next press", async ({
    page,
}) => {
    await recordMessages(page);
    await visit(page);
    await page.route('**/copy-worker-*.js', (route) => route.abort('connectionreset'));
    await run(page, 'The copy could not be used, so your query did not run.');
    await expect
        .poll(async () => (await messages(page)).filter((each) => each !== RUNNING))
        .toEqual([
            'The copy could not be used, so your query did not run. Press "Run it" to try again in a fresh copy of the store.',
        ]);
    await expect(button(page, 'Reset the copy')).toHaveAttribute('aria-disabled', 'true');
    await page.unroute('**/copy-worker-*.js');
    await run(page, 'Your query found 1 row.');
});

test('finds an order placed above, and says when the store has changed since', async ({ page }) => {
    await recordMessages(page);
    await visit(page);
    await placeOrder(page, /^Success: Order 1 went through/);
    await run(page, 'Your query found 2 rows.');
    await expect(table(page).getByRole('row')).toHaveText([
        /order_id\s*sku\s*quantity/,
        /order-1\s*DEMO-SCARCE\s*-1/,
        /seed-order-1\s*DEMO-COMMITTED\s*-3/,
    ]);

    // A refused order changes nothing, so the copy is still the store as it stands.
    const behind = panel(page).getByText(CHANGED);
    const reset = button(page, 'Reset the copy');
    /** What the panel has said, without the words of a run that was slow to start. */
    const said = async () =>
        (await messages(page)).filter((each) => /^(Your query|The store)/.test(each));
    await placeOrder(page, 'Order 2 was refused. None are left to sell.');
    await expect(behind).toHaveCount(0);
    await expect(reset).toHaveAccessibleDescription('');
    await live(page).getByRole('button', { name: 'Cancel 1 from Order 1' }).click();
    await expect(behind).toBeVisible();
    await expect(reset).toHaveAccessibleDescription(CHANGED);
    // Nothing is said as the store changes, and the next run says it with its answer.
    await expect.poll(said).toEqual(['Your query found 2 rows.']);
    await run(page, 'Your query found 2 rows.');
    await expect(behind).toBeVisible();
    await expect
        .poll(said)
        .toEqual(['Your query found 2 rows.', `Your query found 2 rows. ${CHANGED}`]);

    await reset.click();
    await expect(behind).toHaveCount(0);
    await expect(reset).toHaveAccessibleDescription('');
    await run(page, 'Your query found 3 rows.');
});

test("keeps the live store's data and rules from a statement that turns them off", async ({
    page,
}) => {
    await visit(page);
    await run(
        page,
        'Your query ran.',
        'do $$ begin reset role; alter table reservations disable trigger user; delete from reservations; update stock set physical = 999; end $$'
    );
    await run(page, 'Your query found 1 row.', 'select count(*) as left_over from reservations');
    await expect(table(page).getByRole('cell')).toHaveText('0');

    const rules = page.getByRole('region', { name: 'Try to break it' });
    await rules.getByText('Try to break it', { exact: true }).click();
    await rules.getByRole('button', { name: 'Change a past entry as the owner' }).click();
    await expect(rules.getByText('Blocked, as it should be.')).toBeVisible();
    await placeOrder(page, /^Success: Order 1 went through/);
    await placeOrder(page, 'Order 2 was refused. None are left to sell.');

    // A reset finds the live store's own data, and its rules back in place.
    await button(page, 'Reset the copy').click();
    await run(page, 'Your query found 2 rows.', 'select order_id from reservations');
    await run(page, /append only/, 'do $$ begin reset role; delete from reservations; end $$');
    await placeOrder(page, 'Order 3 was refused. None are left to sell.');
});

test('stops a query at its time, with the page still answering, and runs the next', async ({
    page,
}) => {
    await recordMessages(page);
    await visit(page);
    await run(page, 'Your query ran.', "create temp table mine as select 'here' as kept");
    // The first run makes the copy, which on a slow machine takes long enough to be said, so only
    // what is said after it is held.
    await expect.poll(async () => (await messages(page)).at(-1)).toBe('Your query ran.');
    const before = (await messages(page)).length;
    const since = async () => (await messages(page)).slice(before);
    await field(page).fill(ENDLESS);
    await field(page).press('Control+Enter');
    await expect(panel(page).getByText(RUNNING)).toBeVisible();
    await expect.poll(since).toEqual([RUNNING]);
    // The store above takes an order while the statement runs.
    await placeOrder(page, /^Success: Order 1 went through/);
    await expect(button(page, 'Stop')).toBeVisible();
    await field(page).focus();

    await expect(panel(page).getByText('Your query was stopped after 5 seconds.')).toBeVisible({
        timeout: 10_000,
    });
    await expect(panel(page).getByText(GONE)).toBeVisible();
    await expect(button(page, 'Stop')).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(button(page, 'Reset the copy')).toHaveAttribute('aria-disabled', 'true');
    await expect
        .poll(since)
        .toEqual([
            RUNNING,
            'Success: Order 1 went through, with 1 set aside for it.',
            `Your query was stopped after 5 seconds. ${GONE}`,
        ]);
    // The next runs in a fresh copy, where the order just placed is and the table made before is not.
    await run(page, /relation "mine" does not exist/, 'select * from mine');
    await run(page, 'Your query found 2 rows.', 'select order_id from reservations');
});

test('stops a query at a press, and moves focus from "Stop" to "Run it"', async ({ page }) => {
    await recordMessages(page);
    await visit(page);
    await field(page).fill(ENDLESS);
    await button(page, 'Run it').focus();
    await page.keyboard.press('Enter');
    await expect(button(page, 'Stop')).toBeVisible();
    await expect(button(page, 'Run it')).toBeFocused();
    // The shortcut does nothing while a query runs.
    await field(page).press('Control+Enter');
    // A press sooner than this drops the running message, since it is out of date by then.
    await expect.poll(() => messages(page)).toEqual([RUNNING]);
    await button(page, 'Stop').focus();
    await page.keyboard.press('Enter');
    await expect(panel(page).getByText('You stopped your query.')).toBeVisible();
    await expect(button(page, 'Run it')).toBeFocused();
    await expect.poll(() => messages(page)).toEqual([RUNNING, `You stopped your query. ${GONE}`]);
    await expect.poll(() => page.workers()).toHaveLength(0);
    await run(page, 'Your query found 1 row.', 'select 1');
});

for (const { outcome, text, says } of [
    {
        outcome: 'rows',
        text: 'select n from generate_series(1, 40) as n',
        says: 'Your query found 40 rows. These are the first 10.',
    },
    {
        outcome: 'no rows',
        text: 'select 1 where false',
        says: 'Your query ran and found no rows.',
    },
    {
        outcome: 'a change',
        text: "insert into reservations (merchant_id, sku, order_id, quantity, reason) values ('acme', 'DEMO-1', 'mine', -1, 'order_placed')",
        says: 'Your query changed 1 row in the copy.',
    },
    {
        outcome: 'an error',
        text: 'delete from reservations',
        says: 'Postgres answered with an error. permission denied for table reservations. Error 42501.',
    },
    {
        outcome: 'an open transaction',
        text: 'begin',
        says: 'Your query ran. Your query left a transaction open, so it was rolled back.',
    },
    {
        outcome: 'a database that broke',
        text: 'do $$ begin create function pg_temp.f(int) returns int language plpgsql as $f$ begin return pg_temp.f($1 + 1); end $f$; perform pg_temp.f(1); end $$',
        says: `The copy failed while it ran your query. ${GONE}`,
    },
]) {
    test(`says ${outcome} once, each time, and leaves focus where it was`, async ({ page }) => {
        await recordMessages(page);
        await visit(page);
        await field(page).fill(text);
        for (const times of [1, 2]) {
            await field(page).press('Control+Enter');
            await expect
                .poll(async () => (await messages(page)).filter((each) => each !== RUNNING))
                .toEqual(Array(times).fill(says));
            await expect(field(page)).toBeFocused();
            await expect(button(page, 'Run it')).not.toHaveAttribute('aria-disabled', 'true');
        }
        await expect(
            panel(page).locator('[role=status], [role=alert], [role=log], [aria-live]')
        ).toHaveCount(0);
    });
}

test('gives an error for an encoding the page leaves out, and answers the next query', async ({
    page,
}) => {
    await visit(page);
    await run(page, 'could not load library', "select convert_from('\\x82a0', 'SJIS')");
    await run(page, 'Your query found 1 row.', "select convert_from('\\xe9', 'LATIN1') as letter");
    await expect(table(page).getByRole('cell')).toHaveText('é');
});

test('says a reset once, leaves focus on its button, and asks for a query when there is none', async ({
    page,
}) => {
    await recordMessages(page);
    await visit(page);
    await expect(button(page, 'Reset the copy')).toHaveCount(0);
    await run(page, 'Your query found 1 row.');
    await expect.poll(() => messages(page)).toContain('Your query found 1 row.');
    await button(page, 'Reset the copy').focus();
    await page.keyboard.press('Enter');
    const cleared = 'The copy was cleared. Your next query runs in a fresh copy of the store.';
    await expect(panel(page).getByText(cleared)).toBeVisible();
    await expect
        .poll(async () => (await messages(page)).slice(-2))
        .toEqual(['Your query found 1 row.', cleared]);
    await expect(table(page)).toHaveCount(0);
    await expect(button(page, 'Reset the copy')).toBeFocused();
    await expect(button(page, 'Reset the copy')).toHaveAttribute('aria-disabled', 'true');

    for (const blank of ['', '  \n ']) {
        await field(page).fill(blank);
        await button(page, 'Run it').click();
        await expect(field(page)).toHaveAccessibleDescription(
            /Type a query, or choose an example\.$/
        );
        await expect(field(page)).toBeFocused();
    }
    await expect.poll(() => page.workers()).toHaveLength(0);
});

test('puts an example in the field without running it, and puts typed text back', async ({
    page,
}) => {
    await recordMessages(page);
    await visit(page);
    await expect(panel(page).getByText(/Reloading the page brings back/)).toBeHidden();
    await panel(page).getByText('More queries to try', { exact: true }).click();
    await button(page, "Count every store's items").click();
    await expect(field(page)).toHaveValue(/^select merchant_id, count/);
    await expect(button(page, 'Put back my query')).toHaveCount(0);
    await field(page).fill('select 1 as mine');
    const said = 'Example put in the field.';
    await expect.poll(() => messages(page)).toEqual([said]);
    await button(page, 'Delete the history').click();
    await expect(field(page)).toHaveValue('delete from reservations');
    await expect.poll(() => messages(page)).toEqual([said, said]);
    // Typing since then is swapped for it and kept, while an example as it was put there is not.
    await field(page).fill('delete from stock');
    await button(page, 'Put back my query').click();
    await expect(field(page)).toHaveValue('select 1 as mine');
    await expect(field(page)).toBeFocused();
    await button(page, 'Put back my query').click();
    await expect(field(page)).toHaveValue('delete from stock');
    await button(page, 'Delete the history').click();
    await button(page, 'Put back my query').click();
    await expect(field(page)).toHaveValue('delete from stock');
    await expect(button(page, 'Put back my query')).toHaveCount(0);
    expect(page.workers()).toHaveLength(0);
});

test('runs nothing while a word is being composed', async ({ page }) => {
    await visit(page);
    await field(page).dispatchEvent('keydown', {
        key: 'Enter',
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
    });
    await expect(button(page, 'Reset the copy')).toHaveCount(0);
    await field(page).dispatchEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true });
    await expect(button(page, 'Reset the copy')).toBeVisible();
});

test('shows markup as text, in a value, a column and every part of an error', async ({ page }) => {
    const markup =
        '<img src=x onerror=alert(1)><a href="https://example.com">https://example.com</a>';
    const made = () => panel(page).locator('img, a').count();
    await visit(page);
    await run(
        page,
        'Your query found 1 row.',
        `select '${markup}' as "<b>bold</b>", 1 as twice, 2 as twice, null as none, 9223372036854775807 as big`
    );
    await expect(table(page).getByRole('columnheader')).toHaveText([
        '<b>bold</b>',
        'twice',
        'twice',
        'none',
        'big',
    ]);
    await expect(table(page).getByRole('cell')).toHaveText([
        markup,
        '1',
        '2',
        'null',
        '9223372036854775807',
    ]);
    expect(await made()).toBe(0);

    await run(
        page,
        `${markup} message`,
        `do $$ begin raise exception '${markup} message' using detail = '${markup} detail', hint = '${markup} hint'; end $$`
    );
    await panel(page).getByText('Show the whole error', { exact: true }).click();
    const whole = panel(page).getByRole('region', { name: 'Show the whole error' });
    for (const part of ['ERROR:  ', 'DETAIL:  ', 'HINT:  ']) {
        await expect(whole).toContainText(`${part}${markup}`);
    }
    expect(await made()).toBe(0);
    await expect(panel(page).getByText('Blocked, as it should be.')).toHaveCount(0);
});

test('shows what was cut, and every row it kept when asked', async ({ page }) => {
    await visit(page);
    await run(
        page,
        'Your query found more than 100 rows. These are the first 10.',
        "select n, repeat('x', 5000000) as long from generate_series(1, 200) as n"
    );
    await expect(panel(page).getByText('Values longer than 100 characters are cut.')).toBeVisible();
    await expect(table(page).getByRole('cell').nth(1)).toHaveText(`${'x'.repeat(100)} (cut)`);
    await expect(table(page).getByRole('row')).toHaveCount(11);
    await button(page, 'Show the first 100 rows').click();
    await expect(table(page).getByRole('row')).toHaveCount(101);
    await expect(
        panel(page).getByText('Your query found more than 100 rows. These are the first 100.')
    ).toBeVisible();
    // Pressed from the end of the rows, it stays on the screen as they go from above it.
    const fewer = button(page, 'Show the first 10 rows');
    await fewer.scrollIntoViewIfNeeded();
    await fewer.focus();
    await page.keyboard.press('Enter');
    await expect(table(page).getByRole('row')).toHaveCount(11);
    const again = button(page, 'Show the first 100 rows');
    await expect(again).toBeFocused();
    // Not quite the whole of it, since the page scrolls by whole pixels and the button's edge is a
    // fraction of one.
    await expect(again).toBeInViewport({ ratio: 0.9 });
});

test('shows the running notice and the answer straight under the form, above the queries to try', async ({
    page,
}) => {
    await visit(page);
    const examples = panel(page).getByText('More queries to try', { exact: true });
    await examples.click();
    /** How far down the page something starts and ends. */
    const place = async (what: Locator) => {
        const box = await what.boundingBox();
        if (!box) throw new Error('it is not drawn');
        return { top: box.y, bottom: box.y + box.height };
    };
    const between = async (shown: Locator) => {
        expect((await place(shown)).top).toBeGreaterThanOrEqual(
            (await place(button(page, 'Run it'))).bottom
        );
        expect((await place(shown)).bottom).toBeLessThanOrEqual((await place(examples)).top);
    };
    await field(page).fill(ENDLESS);
    await button(page, 'Run it').click();
    const stop = button(page, 'Stop');
    await expect(stop).toBeVisible();
    await between(stop);
    await stop.click();
    const stopped = answer(page, 'You stopped your query.');
    await expect(stopped).toBeVisible();
    await between(stopped);
});

test('keeps a query, an answer and an error out of every request and the address, and the answer out of the log', async ({
    page,
}) => {
    // The answer's marker is in capitals only once the statement has run, so finding it in the log
    // finds the answer there, where the statement and Postgres's error are kept as they are.
    const sent: string[] = [];
    page.on('request', (request) => {
        sent.push(`${request.url()} ${request.postData() ?? ''}`);
    });
    await visit(page);
    const address = page.url();
    await run(
        page,
        'Your query found 1 row.',
        "select 'typed-marker' as word, upper('row-marker') as answer"
    );
    await expect(table(page)).toContainText('ROW-MARKER');
    await run(
        page,
        'ERROR-MARKER',
        "do $$ begin raise exception '%', upper('error-marker'); end $$"
    );
    expect(page.url()).toBe(address);
    expect(sent.join('\n')).not.toMatch(/marker/i);
    const kept = await page.evaluate<string>(
        'JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie])'
    );
    expect(kept).not.toMatch(/marker/i);

    const log = page.getByRole('region', { name: 'Show every query' });
    await log.getByText('Show every query', { exact: true }).click();
    await expect(log.locator('summary', { hasText: 'Run it, your own query' })).toHaveCount(2);
    for (const summary of await log
        .locator('summary', { hasText: 'Run it, your own query' })
        .all()) {
        await summary.click();
    }
    await expect(
        log.getByText('Your query found 1 row. It ran in the copy, not in the store.')
    ).toBeVisible();
    await expect(log).toContainText("select 'typed-marker' as word");
    await expect(log).toContainText('1 row came back');
    await expect(log).toContainText('ERROR-MARKER');
    await expect(log).not.toContainText('ROW-MARKER');
});

for (const path of [
    "./?query=select%20'planted'&sql=select%20'planted'&q=select%20'planted'#query",
    "./#query=select%20'planted'",
]) {
    test(`does nothing with a statement in the address, as in ${path}`, async ({ page }) => {
        await page.goto(path);
        await expect(live(page).getByRole('region', { name: 'The last item' })).toBeVisible({
            timeout: 60_000,
        });
        if (!path.endsWith('#query')) {
            await panel(page).getByText('Write your own query', { exact: true }).click();
        }
        await expect(field(page)).toHaveValue(
            'select order_id, sku, quantity\nfrom reservations\norder by id desc'
        );
        await expect(button(page, 'Reset the copy')).toHaveCount(0);
        expect(page.workers()).toHaveLength(0);
        const address = page.url();
        await run(page, 'Your query found 1 row.');
        expect(page.url()).toBe(address);
        expect(await field(page).getAttribute('name')).toBeNull();
    });
}

test('has no audit findings with rows, an error or a stopped query on show', async ({ page }) => {
    await visit(page);
    const audit = async () => {
        // A button going off or on fades between its colors, which an audit would read halfway.
        await page.evaluate(
            'Promise.allSettled(document.getAnimations().filter((each) => each instanceof CSSTransition).map((each) => each.finished))'
        );
        const { violations } = await new AxeBuilder({ page }).include('#query').analyze();
        expect(violations).toEqual([]);
    };
    await panel(page).getByText('More queries to try', { exact: true }).click();
    await panel(page).getByText('How the copy works', { exact: true }).click();
    await run(
        page,
        /^Your query found 40 rows\./,
        'select n, null from generate_series(1, 40) as n'
    );
    await audit();
    await run(page, 'no', "do $$ begin raise exception 'no' using hint = 'try again'; end $$");
    await panel(page).getByText('Show the whole error', { exact: true }).click();
    await audit();
    await field(page).fill(ENDLESS);
    await button(page, 'Run it').click();
    await expect(button(page, 'Stop')).toBeVisible();
    await audit();
    await button(page, 'Stop').click();
    await expect(panel(page).getByText('You stopped your query.')).toBeVisible();
    await audit();
});

test('scrolls nothing sideways but its own answer, at 320 pixels and twice the text size', async ({
    page,
}) => {
    await page.setViewportSize({ width: 320, height: 800 });
    // The browser's own default text size, as a visitor sets it.
    const session = await page.context().newCDPSession(page);
    await session.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
    await visit(page);
    await panel(page).getByText('More queries to try', { exact: true }).click();
    await panel(page).getByText('How the copy works', { exact: true }).click();

    /** What reaches past the screen, with what scrolls inside a frame of its own left out. */
    const past = () =>
        page.evaluate<unknown[]>(`(() => {
            const scope = document.querySelector('#query');
            const screen = document.documentElement.clientWidth;
            const within = [...scope.querySelectorAll('*')]
                .filter((each) => !each.parentElement.closest('pre, .dk-table-scroll'))
                .filter((each) => each.getBoundingClientRect().right > screen + 1)
                .map((each) => each.tagName);
            return [...within, document.documentElement.scrollWidth - screen];
        })()`);
    const long = 'x'.repeat(300);
    await run(page, 'Your query found 1 row.', `select '${long}' as "${'y'.repeat(60)}"`);
    expect(await page.evaluate('getComputedStyle(document.documentElement).fontSize')).toBe('32px');
    expect(await past()).toEqual([0]);
    await run(page, long, `do $$ begin raise exception '${long}' using hint = '${long}'; end $$`);
    await panel(page).getByText('Show the whole error', { exact: true }).click();
    expect(await past()).toEqual([0]);
    await field(page).fill(ENDLESS);
    await button(page, 'Run it').click();
    await expect(button(page, 'Stop')).toBeVisible();
    expect(await past()).toEqual([0]);
    await button(page, 'Stop').click();
    await expect(panel(page).getByText(GONE)).toBeVisible();
    expect(await past()).toEqual([0]);
});
