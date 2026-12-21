import AxeBuilder from '@axe-core/playwright';
import { expect, type Locator, type Page, test } from '@playwright/test';

/*
 * A visit to the built demo.
 *
 * Nothing is mocked. The page starts Postgres in the browser, applies the
 * service's schema and seeds the demo data, and every order below is a
 * real transaction against it. The page is audited with axe as a visitor
 * sees it, once on arrival and again after it has been used.
 */

const audit = async (page: Page) => {
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
};

// The page is at the base URL itself, so the path is relative to it rather
// than to the origin, which would drop the repository's path on Pages.
const visit = (page: Page) => page.goto('.');

// Postgres starts in the page, which takes a few seconds, and the live
// section replaces the starting card once it has. The product panel
// arrives with the first read of the inventory, a moment later, so it is
// the signal that the page is ready to be used.
const ready = async (page: Page) => {
    const live = page.getByRole('region', { name: 'Run the service' });
    await expect(live.getByRole('region', { name: 'Working with DEMO-1' })).toBeVisible({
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
    // counts.
    const drawn = (words: string) => race.getByText(words).filter({ visible: true });
    await expect(drawn('Order placed')).toHaveCount(2);
    await expect(race.getByRole('status')).toHaveText(
        'Error: Sold twice. The store took 2 orders for 1 item, so its stock now stands at -1. One shopper was promised an item that does not exist.'
    );

    await race.getByRole('radio', { name: /^With protection/ }).check();
    await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
    await stepToTheEnd(page);
    await expect(drawn('Order placed')).toHaveCount(1);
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

test('keeps the database steps behind their disclosure until it is opened', async ({ page }) => {
    await visit(page);
    const race = page.getByRole('region', { name: 'Two shoppers, one item' });
    const sql = race.getByRole('region', { name: 'Show the database steps' });
    await expect(race.getByText(/^Step 1 of \d+, shopper A$/)).toBeVisible();
    await expect(sql).toBeHidden();
    await race.getByText('Show the database steps').click();
    await expect(sql).toBeVisible();
    await expect(sql).toContainText("select physical from stock where sku = 'LAST-ONE';");
    // It stays open as the race steps on.
    await race.getByRole('button', { name: 'Next step' }).click();
    await expect(sql).toBeVisible();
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

test('places an order for Acme, switches to Globex, and still has no audit findings', async ({
    page,
}) => {
    await visit(page);
    const live = await ready(page);
    const merchant = (name: string) =>
        live.getByRole('radiogroup', { name: 'Merchant' }).getByRole('radio', { name });
    await expect(merchant('Acme Supply Co')).toBeChecked();
    // A product's name as Playwright works it out: the choice's word, the comma only a screen reader
    // reads, then the figure and the hint.
    const product = (name: RegExp) =>
        live.getByRole('radiogroup', { name: 'Product' }).getByRole('radio', { name });
    await expect(product(/^DEMO-1\s*,\s*5 available of 5$/)).toBeChecked();
    await expect(product(/^DEMO-COMMITTED\s*,\s*7 available of 10$/)).toBeVisible();

    // Acme's DEMO-1 starts with an empty ledger: the header row and nothing else.
    const ledger = live.getByRole('region', { name: 'Ledger' });
    await expect(ledger.getByRole('row')).toHaveCount(1);

    await live.getByRole('button', { name: 'Place an order' }).click();
    await expect(
        live.getByText('Order order-1 for 1: the store appended one entry.')
    ).toBeVisible();
    await expect(ledger.getByRole('row')).toHaveCount(2);
    const entry = ledger.getByRole('row', { name: /order-1/ });
    await expect(entry).toContainText('order_placed');
    await expect(entry.getByRole('cell', { name: '-1', exact: true })).toBeVisible();
    await expect(product(/^DEMO-1\s*,\s*4 available of 5$/)).toBeVisible();
    await expect(live.getByText('order-1 has 1 reserved')).toBeVisible();

    // The other merchant has its own DEMO-1, with its own stock and ledger.
    await merchant('Globex Corporation').check();
    await expect(merchant('Globex Corporation')).toBeChecked();
    await expect(product(/^DEMO-1\s*,\s*11 available of 11$/)).toBeChecked();
    await expect(product(/^DEMO-COMMITTED/)).toHaveCount(0);
    await expect(ledger.getByRole('row')).toHaveCount(1);
    await audit(page);

    // Back at Acme, the order is still on the ledger.
    await merchant('Acme Supply Co').check();
    await expect(product(/^DEMO-1\s*,\s*4 available of 5$/)).toBeVisible();
    await expect(ledger.getByRole('row', { name: /order-1/ })).toBeVisible();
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
    await page.getByRole('link', { name: /find "Edit a ledger entry as the service"/ }).click();
    await expect(page).toHaveURL(/#rules$/);
    await ready(page);
    const rules = page.getByRole('region', { name: 'Try to break it' });
    await expect(rules).toBeInViewport();
    await expect(rules).toBeFocused();
});
