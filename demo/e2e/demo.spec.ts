import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

/*
 * A visit to the built demo.
 *
 * Nothing is mocked. The page starts Postgres in the browser, on a database
 * the build saved with the service's schema and roles, and seeds the demo
 * data, and every order below is a real transaction against it. The page is
 * audited with axe as a visitor sees it, once on arrival and again after it
 * has been used.
 */

const audit = async (page: Page) => {
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
};

// The page is at the base URL itself, so the path is relative to it rather
// than to the origin, which would drop the repository's path on Pages.
const visit = (page: Page) => page.goto('.');

// Postgres starts in the page, which takes a moment, and the live
// section replaces the starting card once it has. The item's panel
// arrives with the first read of the inventory, a moment later, so it is
// the signal that the page is ready to be used.
const ready = async (page: Page) => {
    const live = page.getByRole('region', { name: 'Try it yourself' });
    await expect(live.getByRole('region', { name: 'The last item' })).toBeVisible({
        timeout: 60_000,
    });
    return live;
};

const stepToTheEnd = async (page: Page) => {
    const next = page.getByRole('button', { name: 'Next step' });
    // Bounded, so a walkthrough that never finishes fails here rather than
    // hanging the run. No strategy takes more than six steps.
    for (let step = 0; step < 8 && (await next.isEnabled()); step += 1) await next.click();
    await expect(next).toBeDisabled();
};

test('arrives on the page, says whose demo it is, and has no audit findings', async ({ page }) => {
    await visit(page);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Two shoppers want the last item. Exactly one gets it.'
    );
    const strip = page.getByRole('navigation', { name: 'Portfolio' });
    await expect(strip.getByRole('link', { name: 'Jason Poteet' })).toBeVisible();
    await expect(strip.getByRole('link', { name: 'How it works' })).toBeVisible();
    await expect(strip.getByRole('link', { name: 'Source on GitHub' })).toBeVisible();
    await ready(page);
    await audit(page);
});

/** Where the strip's links sit, and how tall the strip is, as the screen draws it. */
const stripLayout = async (page: Page) => {
    const strip = page.getByRole('navigation', { name: 'Portfolio' });
    const box = async (locator: Locator, what: string) => {
        const drawn = await locator.boundingBox();
        if (!drawn) throw new Error(`expected ${what} to be drawn`);
        return drawn;
    };
    const links = await Promise.all(
        (await strip.getByRole('link').all()).map((link, i) => box(link, `link ${String(i + 1)}`))
    );
    const title = await box(page.getByRole('heading', { level: 1 }), "the page's title");
    const first = links[0];
    if (!first) throw new Error('expected the strip to have links');
    return {
        height: Math.round((await box(page.locator('.dk-strip'), 'the strip')).height),
        startsAtTitle: Math.round(first.x - title.x),
        inset: Math.round(first.x),
        starts: links.map((link) => Math.round(link.x)),
        tops: links.map((link) => Math.round(link.y)),
        // Between links on one row, so a link that wrapped is told by its top, not its gap.
        gaps: links.slice(1).flatMap((link, i) => {
            const before = links[i];
            if (before?.y !== link.y) return [];
            return [Math.round(link.x - (before.x + before.width))];
        }),
    };
};

test('draws the strip on a wide screen as every demo does, its links together on the left', async ({
    page,
    isMobile,
}) => {
    test.skip(isMobile, 'the phone project checks the phone');
    await page.setViewportSize({ width: 1280, height: 800 });
    await visit(page);
    // The links start on the page's column, where its title does, side by side, one row tall over
    // the rule below it.
    expect(await stripLayout(page)).toMatchObject({
        height: 41,
        startsAtTitle: 0,
        tops: [0, 0, 0],
        gaps: [24, 24],
    });
});

test('draws the strip on a phone in rows of links 16px apart', async ({ page, isMobile }) => {
    test.skip(!isMobile, 'the desktop project checks the wide screen');
    // Where the links wrap depends on the font, so what is held is what any font gives: links on
    // one row 16px apart, each row a link's height below the last, and a link that wraps starting
    // at the row's inset.
    for (const width of [412, 360]) {
        await page.setViewportSize({ width, height: 800 });
        await visit(page);
        const { tops, gaps, starts, inset } = await stripLayout(page);
        expect(gaps.every((gap) => gap === 16)).toBe(true);
        expect(tops.every((top) => top % 40 === 0)).toBe(true);
        tops.forEach((top, i) => {
            if (i > 0 && top !== tops[i - 1]) expect(starts[i]).toBe(inset);
        });
    }
});

test('walks the race to its end: sold twice without protection, sold once with it', async ({
    page,
}) => {
    await visit(page);
    const race = page.getByRole('region', { name: 'Two shoppers, one item' });
    await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
    await expect(race.getByRole('radio', { name: /^Without protection/ })).toBeChecked();

    await stepToTheEnd(page);
    // Each lane keeps the room of every state it can show in hidden copies, so only what is drawn
    // counts. The words are matched whole, since the result says a lane's words in its own sentence.
    const drawn = (words: string) =>
        race.getByText(words, { exact: true }).filter({ visible: true });
    await expect(drawn('Order placed')).toHaveCount(2);
    const ledger = race.getByRole('listitem').filter({ visible: true });
    await expect(ledger).toHaveText(['Shopper A, -1', 'Shopper B, -1']);
    await expect(race.getByRole('status')).toHaveText(
        'Error: Sold twice. The store took 2 orders for 1 item, so its stock now stands at -1. One shopper was promised an item that does not exist.'
    );

    await race.getByRole('radio', { name: /^With protection/ }).check();
    await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
    await stepToTheEnd(page);
    await expect(drawn('Order placed')).toHaveCount(1);
    await expect(ledger).toHaveText(['Shopper A, -1']);
    await expect(drawn('Told it is gone')).toHaveCount(1);
    await expect(race.getByRole('status')).toHaveText(
        'Success: Sold once. One shopper got the item, and the other was told it is gone.'
    );

    await race.getByRole('button', { name: 'Start over' }).click();
    await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
});

/**
 * Records the words each live region on the page gains, from the moment the page starts. A screen
 * reader reads a live region's words when they change, not words that arrive with the region
 * itself, so a region first seen with words in it records nothing until they change. The script is
 * written as text, since the tests compile without the browser's types.
 */
const recordAnnouncements = (page: Page) =>
    page.addInitScript(`
        const heard = [];
        const before = new Map();
        const live =
            '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
        new MutationObserver(() => {
            for (const region of document.querySelectorAll(live)) {
                const words = (region.textContent ?? '').replace(/\\s+/g, ' ').trim();
                const was = before.get(region);
                if (was !== undefined && was !== words && words !== '') heard.push(words);
                before.set(region, words);
            }
        }).observe(document, { childList: true, subtree: true, characterData: true });
        window.heard = heard;
    `);

const announcements = (page: Page) => page.evaluate<string[]>('window.heard');

for (const { strategy, verdict } of [
    { strategy: 'Without protection', verdict: /^Error: Sold twice\. The store took 2 orders/ },
    { strategy: 'With protection', verdict: /^Success: Sold once\./ },
]) {
    test(`announces the race's verdict once when it ends with ${strategy}`, async ({ page }) => {
        await recordAnnouncements(page);
        await visit(page);
        const race = page.getByRole('region', { name: 'Two shoppers, one item' });
        await race.getByRole('radio', { name: new RegExp(`^${strategy}`) }).check();
        await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
        await stepToTheEnd(page);

        const verdicts = async () =>
            (await announcements(page)).filter((words) => /Sold twice|Sold once/.test(words));
        await expect.poll(verdicts).toHaveLength(1);
        // The callout puts its words in a tenth of a second after it mounts, so half a second
        // later is past any second time they could be put in.
        await page.waitForTimeout(500);
        const heard = await verdicts();
        expect(heard).toHaveLength(1);
        expect(heard[0]).toMatch(verdict);
    });
}

test('moves focus to "Start over" when the race ends, stepped by keyboard', async ({ page }) => {
    await visit(page);
    const race = page.getByRole('region', { name: 'Two shoppers, one item' });
    const next = race.getByRole('button', { name: 'Next step' });
    await next.focus();
    // Bounded as stepToTheEnd is. Enter presses whatever has focus, as a visitor's key would, so
    // focus is checked on "Next step" before each press.
    for (let step = 0; step < 8 && (await next.isEnabled()); step += 1) {
        await expect(next).toBeFocused();
        await page.keyboard.press('Enter');
    }
    await expect(next).toBeDisabled();
    await expect(race.getByRole('button', { name: 'Start over' })).toBeFocused();
});

// "Start over", and "Back" from the second step, take the race to step 1, which turns both off, so
// focus goes on to "Next step" rather than staying on a control that is off.
for (const { pressed, steps } of [
    { pressed: 'Start over', steps: 2 },
    { pressed: 'Back', steps: 1 },
]) {
    test(`moves focus to "Next step" when "${pressed}" returns the race to step 1`, async ({
        page,
    }) => {
        await visit(page);
        const race = page.getByRole('region', { name: 'Two shoppers, one item' });
        const next = race.getByRole('button', { name: 'Next step' });
        for (let step = 0; step < steps; step += 1) await next.click();
        await race.getByRole('button', { name: pressed }).focus();
        await page.keyboard.press('Enter');
        await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
        await expect(next).toBeFocused();
    });
}

/**
 * Records, in order, the words each live region gains and where focus is as they go in, so the
 * order a screen reader meets them in can be read back. Written as text, as the recorder above is.
 */
const recordSpeechOrder = (page: Page) =>
    page.addInitScript(`
        const said = [];
        const before = new Map();
        const live =
            '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
        new MutationObserver(() => {
            for (const region of document.querySelectorAll(live)) {
                const words = (region.textContent ?? '').replace(/\\s+/g, ' ').trim();
                const was = before.get(region);
                if (was !== undefined && was !== words && words !== '') {
                    const focused = (document.activeElement?.textContent ?? '').trim();
                    said.push({ words, focused });
                }
                before.set(region, words);
            }
        }).observe(document, { childList: true, subtree: true, characterData: true });
        window.said = said;
    `);

test('reads the last step, then "Start over", then the result, and reads it again on a second run', async ({
    page,
}) => {
    await recordSpeechOrder(page);
    await visit(page);
    const race = page.getByRole('region', { name: 'Two shoppers, one item' });
    const said = () => page.evaluate<{ words: string; focused: string }[]>('window.said');
    const run = async () => {
        const from = (await said()).length;
        await stepToTheEnd(page);
        await expect
            .poll(async () =>
                (await said()).slice(from).some(({ words }) => /Sold twice/.test(words))
            )
            .toBe(true);
        return (await said()).slice(from);
    };

    const first = await run();
    const verdictAt = first.findIndex(({ words }) => /Sold twice/.test(words));
    expect(first[verdictAt - 1]?.words).toMatch(/^Step 4 of 4, shopper B\s*Shopper B orders too\./);
    expect(first[verdictAt]?.focused).toBe('Start over');
    expect(first.filter(({ words }) => /Sold twice/.test(words))).toHaveLength(1);

    await race.getByRole('button', { name: 'Start over' }).click();
    const second = await run();
    expect(second.filter(({ words }) => /Sold twice/.test(words))).toHaveLength(1);
});

test('keeps the database steps behind their disclosure, then follows the current step', async ({
    page,
}) => {
    await visit(page);
    const race = page.getByRole('region', { name: 'Two shoppers, one item' });
    const sql = race.getByRole('region', { name: 'Database steps' });
    await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
    await expect(sql).toBeHidden();
    await race.getByText('Show the database steps').click();
    await expect(sql).toBeVisible();
    await expect(sql).toContainText("select physical from stock where sku = 'LAST-ONE';");
    // It stays open as the race steps on, with what a store would send for each shopper's order.
    const next = race.getByRole('button', { name: 'Next step' });
    await next.click();
    await expect(sql).toBeVisible();
    for (const order of ['order-A', 'order-B']) {
        await next.click();
        await expect(sql).toContainText(`values ('LAST-ONE', '${order}', -1, 'order_placed');`);
    }
});

test('compares another approach, whose choice always shows the protection that runs', async ({
    page,
}) => {
    await visit(page);
    const race = page.getByRole('region', { name: 'Two shoppers, one item' });
    const choice = (name: string) => race.getByRole('radio', { name: new RegExp(`^${name}`) });
    await race.getByText('Compare another approach').click();
    // Nothing protects the race at first, so neither protection is checked.
    await expect(choice('Without protection')).toBeChecked();
    await expect(choice('Take turns')).not.toBeChecked();
    await expect(choice('Retry on a clash')).not.toBeChecked();

    await choice('Retry on a clash').check();
    await expect(choice('With protection')).toBeChecked();
    await expect(race.getByText(/^Step 1 of 6, shopper A$/)).toBeVisible();
    await stepToTheEnd(page);
    await expect(
        race.getByText(/^Step 6 of 6, shopper B$/).filter({ visible: true })
    ).toBeVisible();
    await expect(race.getByRole('status')).toHaveText(/^Success: Sold once\./);

    await choice('Without protection').check();
    await expect(choice('Retry on a clash')).not.toBeChecked();
    await expect(race.getByText(/^Step 1 of 4, shopper A$/)).toBeVisible();
    // "With protection" brings back the protection last picked.
    await choice('With protection').check();
    await expect(choice('Retry on a clash')).toBeChecked();
    await expect(race.getByText(/^Step 1 of 6, shopper A$/)).toBeVisible();
});

test('places an order, switches to Globex, and still has no audit findings', async ({ page }) => {
    await visit(page);
    const live = await ready(page);
    // An item's name as Playwright works it out: the choice's word, the comma only a screen reader
    // reads, then the figure and the hint, which ends in the item's code.
    const item = (name: RegExp) =>
        live.getByRole('radiogroup', { name: 'Choose an item' }).getByRole('radio', { name });
    await expect(item(/^The last item\s*,\s*1 available of 1, code DEMO-SCARCE$/)).toBeChecked();
    await expect(
        item(/^A partly ordered item\s*,\s*7 available of 10, code DEMO-COMMITTED$/)
    ).toBeVisible();

    // The history sits behind its summary, and the last item's starts empty: the header row alone.
    const panel = live.getByRole('region', { name: 'The last item' });
    await panel.getByText("The store's history for this item").click();
    const history = live.getByRole('region', { name: "The store's history for this item" });
    await expect(history.getByRole('row')).toHaveCount(1);

    const place = live.getByRole('button', { name: 'Place an order' });
    const answers = live.getByRole('list', { name: 'Answers' });
    await place.click();
    await expect(answers.getByText('Order 1 went through, with 1 set aside for it.')).toBeVisible();
    await expect(history.getByRole('row')).toHaveCount(2);
    const entry = history.getByRole('row', { name: /Order 1/ });
    await expect(entry).toContainText('Ordered');
    await expect(entry).not.toContainText('order_placed');
    await expect(entry.getByRole('cell', { name: '-1', exact: true })).toBeVisible();
    await expect(item(/^The last item\s*,\s*0 available of 1/)).toBeVisible();
    await expect(live.getByText('Order 1 has 1 set aside')).toBeVisible();

    // The second order for the last item is refused, the first step's point.
    await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    await place.click();
    await expect(answers.getByText('Order 2 was refused. None are left to sell.')).toBeVisible();

    // The other store has its own stock and history, and opens on its own item.
    await panel.getByText('More to try', { exact: true }).click();
    const store = (name: string) =>
        live.getByRole('radiogroup', { name: 'Store' }).getByRole('radio', { name });
    await expect(store('Acme Supply Co')).toBeChecked();
    await store('Globex Corporation').check();
    await expect(store('Globex Corporation')).toBeChecked();
    await expect(item(/^An item in stock\s*,\s*11 available of 11, code DEMO-1$/)).toBeChecked();
    await expect(item(/^A partly ordered item/)).toHaveCount(0);
    await expect(
        live.getByRole('region', { name: "The store's history for this item" }).getByRole('row')
    ).toHaveCount(1);
    await audit(page);

    // Back at Acme, the last item is chosen again, and the order is still in its history.
    await store('Acme Supply Co').check();
    await expect(item(/^The last item\s*,\s*0 available of 1/)).toBeChecked();
    await expect(
        live.getByRole('region', { name: "The store's history for this item" }).getByRole('row', {
            name: /Order 1/,
        })
    ).toBeVisible();
});

/**
 * Records each message a screen reader would read as it arrives: the words of every element added
 * inside a live region, one message for each. A message added twice with the same words is two
 * messages, and the words of a region present from the start are not recorded.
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

test('reads each answer once as its own message, a repeated one again, and no details', async ({
    page,
}) => {
    await recordMessages(page);
    await visit(page);
    const live = await ready(page);
    const place = live.getByRole('button', { name: 'Place an order' });
    const answers = live.getByRole('list', { name: 'Answers' }).getByRole('listitem');
    // Each press waits for the last answer to be said and the button to be free again, as a
    // listener who waits to hear it would. Words said in quicker succession take one another's
    // place before they are read.
    const press = async (button: Locator, heard: number) => {
        await button.click();
        await expect.poll(async () => (await messages(page)).length).toBe(heard);
        await expect(button).not.toHaveAttribute('aria-disabled', 'true');
    };
    await press(place, 1);
    await press(place, 2);

    // Order 2 was refused, so sending it again with its receipt gives the same answer, twice.
    await live.getByText('More to try', { exact: true }).click();
    const retry = live.getByRole('button', { name: 'Retry the last order' });
    await press(retry, 3);
    await press(retry, 4);
    await expect(answers).toHaveCount(4);

    const again =
        'Refused: Acme Supply Co got Order 2 again with the same receipt. It placed nothing new and refused it again. None are left to sell.';
    await expect
        .poll(() => messages(page))
        .toEqual([
            'Success: Order 1 went through, with 1 set aside for it.',
            'Order 2 was refused. None are left to sell.',
            again,
            again,
        ]);
});

test('places an order when Enter is pressed in the quantity', async ({ page }) => {
    await visit(page);
    const live = await ready(page);
    await live.getByRole('spinbutton', { name: 'Quantity' }).press('Enter');
    await expect(
        live.getByRole('list', { name: 'Answers' }).getByText('Order 1 went through')
    ).toBeVisible();
});

test('takes the quantity typed after the field is cleared by keyboard, and says how many are left', async ({
    page,
}) => {
    await visit(page);
    const live = await ready(page);
    await live
        .getByRole('radiogroup', { name: 'Choose an item' })
        .getByRole('radio', { name: /^An item in stock/ })
        .check();
    const quantity = live.getByRole('spinbutton', { name: 'Quantity' });
    await quantity.press('End');
    await quantity.press('Backspace');
    await page.keyboard.type('3');
    await expect(quantity).toHaveValue('3');

    const place = live.getByRole('button', { name: 'Place an order' });
    const answers = live.getByRole('list', { name: 'Answers' }).getByRole('listitem');
    await place.click();
    await expect(answers.first()).toContainText('Order 1 went through, with 3 set aside for it.');
    await expect(live.getByText('Order 1 has 3 set aside')).toBeVisible();
    await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    await place.click();
    await expect(answers.first()).toContainText(
        'Order 2 was refused. Only 2 are left, and it asked for 3.'
    );
});

for (const { typed, button, then } of [
    { typed: '', button: 'Place an order', then: 'Order 1 went through, with 50 set aside' },
    { typed: '0', button: 'Place an order', then: 'Order 1 went through, with 50 set aside' },
    { typed: '1.5', button: 'Place an order', then: 'Order 1 went through, with 50 set aside' },
    { typed: '51', button: 'Place an order', then: 'Order 1 went through, with 50 set aside' },
    { typed: '', button: 'Hold it in a cart', then: 'Cart 1 holds 50 for a minute' },
]) {
    const quantityIs = typed === '' ? 'empty' : typed;
    test(`sends nothing from "${button}" while the quantity is ${quantityIs}, and says what it needs`, async ({
        page,
    }) => {
        await recordMessages(page);
        await visit(page);
        const live = await ready(page);
        await live
            .getByRole('radiogroup', { name: 'Choose an item' })
            .getByRole('radio', { name: /^A well-stocked item/ })
            .check();
        await live.getByText('More to try', { exact: true }).click();
        const quantity = live.getByRole('spinbutton', { name: 'Quantity' });
        const press = live.getByRole('button', { name: button });
        await quantity.fill(typed);
        await press.click();

        // Said once, drawn in the field and read with it, with focus there to put it right.
        const needs = 'Error: Enter a whole number from 1 to 50.';
        await expect.poll(() => messages(page)).toEqual([`Quantity: ${needs}`]);
        await expect(quantity).toBeFocused();
        await expect(quantity).toHaveAttribute('aria-invalid', 'true');
        await expect(quantity).toHaveAccessibleDescription(needs);
        await expect(live.getByText('Enter a whole number from 1 to 50.')).toBeVisible();
        await expect(live.getByRole('list', { name: 'Answers' })).toHaveCount(0);

        // The most the field takes goes through as the first order or cart, and the error goes.
        await quantity.fill('50');
        await press.click();
        const answers = live.getByRole('list', { name: 'Answers' }).getByRole('listitem');
        await expect(answers).toHaveCount(1);
        await expect(answers).toContainText(then);
        await expect(quantity).toHaveAccessibleDescription('');
    });
}

test('shows "Start here" only while the last item is chosen, the only item it is true for', async ({
    page,
}) => {
    await visit(page);
    const live = await ready(page);
    const lead = live.getByText('Start here.');
    const item = (name: RegExp) =>
        live.getByRole('radiogroup', { name: 'Choose an item' }).getByRole('radio', { name });
    await expect(lead).toBeVisible();
    await item(/^An item in stock/).check();
    await expect(lead).toBeHidden();
    await item(/^The last item/).check();
    await expect(lead).toBeVisible();

    // Globex has no last item, so the lead stays away there, and comes back with Acme.
    await live.getByText('More to try', { exact: true }).click();
    const store = (name: string) =>
        live.getByRole('radiogroup', { name: 'Store' }).getByRole('radio', { name });
    await store('Globex Corporation').check();
    await expect(item(/^An item in stock\s*,\s*11 available of 11/)).toBeChecked();
    await expect(lead).toBeHidden();
    await store('Acme Supply Co').check();
    await expect(item(/^The last item/)).toBeChecked();
    await expect(lead).toBeVisible();
});

test('says which stock is shown when a store is chosen, and keeps "More to try" open', async ({
    page,
}) => {
    await recordMessages(page);
    await visit(page);
    const live = await ready(page);
    const more = live.locator('details').filter({ has: page.getByText('More to try') });
    await live.getByText('More to try', { exact: true }).click();
    await live
        .getByRole('radiogroup', { name: 'Store' })
        .getByRole('radio', { name: 'Globex Corporation' })
        .check();
    await expect
        .poll(() => messages(page))
        .toEqual(["Globex Corporation's stock is shown. An item in stock is chosen."]);
    await expect(more).toHaveAttribute('open', '');
    await expect(
        live
            .getByRole('radiogroup', { name: 'Store' })
            .getByRole('radio', { name: 'Globex Corporation' })
    ).toBeChecked();
});

test('takes a cart in the order the page on how it works suggests, after the first step', async ({
    page,
}) => {
    // The guide's order: the first step, then an item that still has some left, then the cart.
    await page.goto('./about/');
    await expect(
        page.getByRole('link', {
            name: 'Choose an item that still has some left, then open "More to try", press "Hold it in a cart" and wait a minute.',
        })
    ).toBeVisible();

    await visit(page);
    const live = await ready(page);
    const place = live.getByRole('button', { name: 'Place an order' });
    const answers = live.getByRole('list', { name: 'Answers' }).getByRole('listitem');
    for (const count of [1, 2]) {
        await place.click();
        await expect(answers).toHaveCount(count);
        // The button is busy until the store has answered and the counts are read again.
        await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    }
    await expect(answers.first()).toContainText('Order 2 was refused. None are left to sell.');

    // A cart for the last item now is refused, with the next step in the refusal.
    await live.getByText('More to try', { exact: true }).click();
    const hold = live.getByRole('button', { name: 'Hold it in a cart' });
    await hold.click();
    await expect(answers.first()).toContainText(
        'Cart 1 was refused. None are left to sell. Choose an item that still has some left.'
    );
    await expect(hold).not.toHaveAttribute('aria-disabled', 'true');

    await live
        .getByRole('radiogroup', { name: 'Choose an item' })
        .getByRole('radio', { name: /^An item in stock/ })
        .check();
    await hold.click();
    await expect(answers.first()).toContainText(
        'Cart 2 holds 1 for a minute while the shopper pays.'
    );
});

test('the explainer reads without the database, audits clean, and lands a reader on a late section', async ({
    page,
}) => {
    await page.goto('./about/');
    await expect(page).toHaveTitle('How inventory-reservations works');
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'How inventory-reservations works'
    );
    await expect(page.getByRole('navigation', { name: 'Portfolio' })).toContainText('How it works');
    const overflow = await page.evaluate<number>(
        'document.documentElement.scrollWidth - window.innerWidth'
    );
    expect(overflow).toBeLessThanOrEqual(0);
    await audit(page);

    // The skip link is the first stop, and lands on the content.
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await skip.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();

    // A story's link names a section that only exists once Postgres is up. The
    // page lands there when it appears, rather than leaving the reader at the top.
    await page.getByRole('link', { name: /find "Rewrite the history as the store"/ }).click();
    await expect(page).toHaveURL(/#rules$/);
    await ready(page);
    const rules = page.getByRole('region', { name: 'Try to break it' });
    await expect(rules).toBeInViewport();
    await expect(rules).toBeFocused();
    // The panel sits behind its summary, and a link to it lands on it open.
    await expect(rules.locator('details').first()).toHaveAttribute('open', '');
    await expect(
        rules.getByRole('button', { name: 'Change a past entry', exact: true })
    ).toBeVisible();
});

/*
 * A row's last action takes the row away with focus on it. Focus goes on to the row now in its
 * place, so the next Tab carries on in the list, and to the item's heading once no row is left,
 * rather than dropping to the page's body. Paying for a cart turns it into an order, and focus
 * goes to that order's row.
 */
for (const { action, make, left } of [
    { action: 'Ship 1 from', make: 'order', left: 'Order 2 has 1 set aside' },
    { action: 'Cancel 1 from', make: 'order', left: 'Order 2 has 1 set aside' },
    { action: 'Empty', make: 'cart', left: 'Cart 2 holds 1' },
    { action: 'Pay for', make: 'cart', left: 'Order 1 has 1 set aside' },
] as const) {
    test(`keeps focus in the list when "${action}" takes a row away, pressed by keyboard`, async ({
        page,
    }) => {
        await visit(page);
        const live = await ready(page);
        await live
            .getByRole('radiogroup', { name: 'Choose an item' })
            .getByRole('radio', { name: /^An item in stock/ })
            .check();
        await live.getByText('More to try', { exact: true }).click();
        const add = live.getByRole('button', {
            name: make === 'order' ? 'Place an order' : 'Hold it in a cart',
        });
        const rows = live
            .getByRole('list', { name: 'Open orders and carts' })
            .getByRole('listitem');
        for (const count of [1, 2]) {
            await add.click();
            await expect(rows).toHaveCount(count);
            await expect(add).not.toHaveAttribute('aria-disabled', 'true');
        }

        const first = make === 'order' ? 'Order 1' : 'Cart 1';
        await live.getByRole('button', { name: `${action} ${first}` }).focus();
        await page.keyboard.press('Enter');
        const row = rows.filter({ hasText: left });
        await expect(row.getByRole('button').first()).toBeFocused();

        // The last row's last action leaves no row, so focus goes to the item's own heading. A
        // cart paid for leaves its order behind, which the order's own action then takes away.
        const last = make === 'order' ? 'Order 2' : action === 'Empty' ? 'Cart 2' : 'Order 1';
        const lastAction = action === 'Pay for' ? 'Ship 1 from' : action;
        if (action === 'Pay for') {
            await live.getByRole('button', { name: 'Empty Cart 2' }).focus();
            await page.keyboard.press('Enter');
            await expect(rows).toHaveCount(1);
            await expect(rows.getByRole('button').first()).toBeFocused();
        }
        await live.getByRole('button', { name: `${lastAction} ${last}` }).focus();
        await page.keyboard.press('Enter');
        await expect(rows).toHaveCount(0);
        await expect(live.getByRole('heading', { name: 'An item in stock' })).toBeFocused();
    });
}

test('sends a retry to the store that took the order, not the one chosen since', async ({
    page,
}) => {
    await visit(page);
    const live = await ready(page);
    const item = (name: RegExp) =>
        live.getByRole('radiogroup', { name: 'Choose an item' }).getByRole('radio', { name });
    await item(/^An item in stock/).check();
    await live.getByRole('button', { name: 'Place an order' }).click();
    const answers = live.getByRole('list', { name: 'Answers' }).getByRole('listitem');
    await expect(answers.first()).toContainText('Order 1 went through, with 1 set aside for it.');
    await expect(item(/^An item in stock\s*,\s*4 available of 5/)).toBeChecked();

    await live.getByText('More to try', { exact: true }).click();
    const store = (name: string) =>
        live.getByRole('radiogroup', { name: 'Store' }).getByRole('radio', { name });
    await store('Globex Corporation').check();
    await expect(item(/^An item in stock\s*,\s*11 available of 11/)).toBeChecked();

    await live.getByRole('button', { name: 'Retry the last order' }).click();
    await expect(answers).toHaveCount(2);
    await expect(answers.first()).toContainText(
        'Acme Supply Co got Order 1 again with the same receipt. It placed nothing new and gave the first answer back.'
    );
    await expect(item(/^An item in stock\s*,\s*11 available of 11/)).toBeChecked();

    await store('Acme Supply Co').check();
    await item(/^An item in stock/).check();
    await expect(item(/^An item in stock\s*,\s*4 available of 5/)).toBeChecked();
});

for (const { action, said, onHand } of [
    { action: 'Ship 1', said: 'Shipped 1 from Order 1.', onHand: 4 },
    { action: 'Cancel 1', said: 'Canceled 1 from Order 1, so it is back on sale.', onHand: 5 },
]) {
    test(`says what "${action}" did, with the stock to match`, async ({ page }) => {
        await visit(page);
        const live = await ready(page);
        const item = (name: RegExp) =>
            live.getByRole('radiogroup', { name: 'Choose an item' }).getByRole('radio', { name });
        await item(/^An item in stock/).check();
        await live.getByRole('button', { name: 'Place an order' }).click();
        await expect(item(/^An item in stock\s*,\s*4 available of 5/)).toBeVisible();

        await live.getByRole('button', { name: `${action} from Order 1` }).click();
        await expect(
            live.getByRole('list', { name: 'Answers' }).getByRole('listitem').first()
        ).toContainText(said);
        await expect(
            item(new RegExp(`^An item in stock\\s*,\\s*${onHand} available of ${onHand},`))
        ).toBeVisible();
    });
}

test("puts a cart's item back on sale when its minute runs out", async ({ page }) => {
    await page.clock.install();
    await visit(page);
    const live = await ready(page);
    const item = (name: RegExp) =>
        live.getByRole('radiogroup', { name: 'Choose an item' }).getByRole('radio', { name });
    await item(/^An item in stock/).check();
    await live.getByText('More to try', { exact: true }).click();
    await live.getByRole('button', { name: 'Hold it in a cart' }).click();
    const cart = live.getByRole('list', { name: 'Open orders and carts' }).getByRole('listitem');
    await expect(cart).toContainText(/\d+ seconds left to pay/);
    await expect(item(/^An item in stock\s*,\s*4 available of 5/)).toBeVisible();

    await page.clock.fastForward(61_000);
    await expect(cart).toContainText('Time ran out, so it is back on sale');
    await expect(item(/^An item in stock\s*,\s*5 available of 5/)).toBeVisible();

    // It is on sale before anyone records it, and paying for the cart now is refused.
    await cart.getByRole('button', { name: 'Pay for Cart 1' }).click();
    await expect(
        live.getByRole('list', { name: 'Answers' }).getByRole('listitem').first()
    ).toContainText('Cart 1 ran out of time, but 5 are still for sale. Place an order instead.');

    // Recording it writes the cart's ending in the history, and takes the cart off the list.
    await cart.getByRole('button', { name: 'Record that it ran out' }).click();
    await expect(
        live.getByRole('list', { name: 'Answers' }).getByRole('listitem').first()
    ).toContainText('Recorded that Cart 1 ran out of time.');
    await expect(cart).toHaveCount(0);
});

for (const { path, arrives } of [
    { path: '.', arrives: 'on the page' },
    { path: './#live', arrives: 'by a link to the store' },
]) {
    test(`moves focus from the loading card to the store that replaces it, without scrolling, for a visitor who arrives ${arrives}`, async ({
        page,
    }) => {
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route('**/pglite-*.wasm', async (route) => {
            await held;
            await route.continue();
        });
        await page.goto(path);
        const link = page.getByRole('link', { name: 'read how it works' });
        await expect(link).toBeVisible();
        // Bounded, so a link the keyboard cannot reach fails here rather than hanging the run.
        const reached = () =>
            page.evaluate<boolean>("document.activeElement.textContent === 'read how it works'");
        for (let press = 0; press < 20 && !(await reached()); press += 1) {
            await page.keyboard.press('Tab');
        }
        await expect(link).toBeFocused();
        const scrolled = () => page.evaluate<number>('Math.round(window.scrollY)');
        const before = await scrolled();

        release();
        const live = await ready(page);
        await expect(live).toBeFocused();
        expect(await scrolled()).toBe(before);
    });
}

test('leaves a visitor who scrolls away where they are when the store arrives', async ({
    page,
}) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/pglite-*.wasm', async (route) => {
        await held;
        await route.continue();
    });
    // A link to the store lands on its loading card, and would bring the page back to the store
    // once it arrives.
    await page.goto('./#live');
    await expect(page.getByText(/^Starting the demo's database/)).toBeInViewport();
    await page.mouse.move(200, 300);
    await page.mouse.wheel(0, -10_000);
    const top = page.getByRole('heading', { level: 1 });
    await expect(top).toBeInViewport();

    release();
    const live = await ready(page);
    await expect(top).toBeInViewport();
    await expect(live).not.toBeFocused();
});

// Paying for a cart turns it into an order, so focus goes to that order's row, wherever the list
// puts it, rather than to whichever row now stands where the cart was.
test('keeps focus on the order a cart became when "Pay for" takes the cart away', async ({
    page,
}) => {
    await visit(page);
    const live = await ready(page);
    await live
        .getByRole('radiogroup', { name: 'Choose an item' })
        .getByRole('radio', { name: /^An item in stock/ })
        .check();
    await live.getByText('More to try', { exact: true }).click();
    const hold = live.getByRole('button', { name: 'Hold it in a cart' });
    const rows = live.getByRole('list', { name: 'Open orders and carts' }).getByRole('listitem');
    for (const count of [1, 2, 3]) {
        await hold.click();
        await expect(rows).toHaveCount(count);
        await expect(hold).not.toHaveAttribute('aria-disabled', 'true');
    }
    await live.getByRole('button', { name: 'Pay for Cart 3' }).focus();
    await page.keyboard.press('Enter');
    const order = rows.filter({ hasText: 'Order 1 has 1 set aside' });
    await expect(order).toHaveCount(1);
    await expect(order.getByRole('button').first()).toBeFocused();
});
