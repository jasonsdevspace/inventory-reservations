import { expect, type Page, test } from '@playwright/test';

/*
 * The pages on a narrow screen and at twice the text size. Nothing reaches past the screen's edge,
 * at rest, once the demo has been used or as a chart shows a point's numbers, and a chart that has
 * less room keeps its words large enough to read and clear of one another. The numbers for a point
 * never cover the chart or move the page, here and on a wide screen.
 *
 * Measured in the page, as the browser draws it. The tests' own types have no DOM, so the
 * measuring is written as the page's script.
 */

const SCREENS = [320, 390].flatMap((width) => [1, 2].map((scale) => ({ width, scale })));

/**
 * Opens a page with the browser's own default text size set, as a visitor sets it, which every rem
 * is drawn from. The session stays attached for the whole test, since the browser goes back to its
 * usual size at the first page opened after one ends, and the size drawn is checked.
 */
const openAt = async (page: Page, path: string, width: number, scale: number) => {
    await page.setViewportSize({ width, height: 800 });
    const session = await page.context().newCDPSession(page);
    await session.send('Page.setFontSizes', {
        fontSizes: { standard: 16 * scale, fixed: 13 * scale },
    });
    await page.goto(path);
    const size = await page.evaluate<string>('getComputedStyle(document.documentElement).fontSize');
    expect(size, 'the text size the browser draws').toBe(`${String(16 * scale)}px`);
};

/** The demo once Postgres has started in it, so every part is on the page. */
const started = (page: Page) =>
    expect(page.getByRole('region', { name: 'The last item' })).toBeVisible({
        timeout: 60_000,
    });

/** What reaches past the screen, but for what a box of its own scrolls, such as a table's frame. */
const PAST_THE_EDGE = `(() => {
    const screen = document.documentElement.clientWidth;
    const held = (element) => {
        for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) {
            if (getComputedStyle(at).overflowX !== 'visible') return true;
        }
        return false;
    };
    const found = [...document.querySelectorAll('body *')]
        .filter((element) => {
            const box = element.getBoundingClientRect();
            if (box.width <= 1 || held(element)) return false;
            // A word too long for its box runs on past it, where the box itself ends in time.
            // A drawing's parts have no such width, and their boxes say where their words end.
            const spills = getComputedStyle(element).overflowX === 'visible' &&
                !element.matches('svg *') && element.clientWidth > 0 && box.left + element.scrollWidth > screen + 1;
            return box.left < -1 || box.right > screen + 1 || spills;
        })
        .map((element) => element.tagName.toLowerCase() + '.' + (element.getAttribute('class') ?? ''));
    const wide = document.documentElement.scrollWidth;
    return wide > screen ? ['the page is ' + wide + ' wide', ...found] : found;
})()`;

/** The size each chart draws its smallest words at, and the words on a line that run together. */
const CHART_WORDS = `[...document.querySelectorAll('.chart svg')].map((svg) => {
    const words = [...svg.querySelectorAll('text')].map((text) => ({
        says: text.textContent,
        size: parseFloat(getComputedStyle(text).fontSize) * text.getScreenCTM().a,
        box: text.getBoundingClientRect(),
    }));
    return {
        smallest: Math.min(...words.map(({ size }) => size)),
        touching: words.flatMap((a, i) => words.slice(i + 1)
            .filter((b) => a.box.left < b.box.right && b.box.left < a.box.right &&
                Math.abs(a.box.top - b.box.top) < a.box.height / 2)
            .map((b) => a.says + ' and ' + b.says)),
    };
})`;

/** What a chart says before a point is chosen, where the point's numbers then show. */
const HINT = 'Point or tap here, or open “Show the numbers”';

/** How far down the page each plot sits, and the table's button under the charts. */
const PLACES = `[...document.querySelectorAll('.chart svg, #benchmark-numbers')].map(
    (element) => Math.round(element.getBoundingClientRect().top + window.scrollY)
)`;

for (const { width, scale } of SCREENS) {
    const at = `at ${String(width)} pixels and ${String(scale * 100)}% text`;

    test(`the demo fits its screen as it is used, ${at}`, async ({ page }) => {
        await openAt(page, '.', width, scale);
        await started(page);
        expect(await page.evaluate(PAST_THE_EDGE)).toEqual([]);

        const next = page.getByRole('button', { name: 'Next step' });
        for (let step = 0; step < 8 && (await next.isEnabled()); step += 1) await next.click();
        await expect(next).toBeDisabled();
        // An item with more than one left, so an order and a cart both take one.
        await page.getByRole('radio', { name: /^An item in stock/ }).check();
        await page.getByRole('button', { name: 'Place an order' }).click();
        await expect(page.getByText('Order 1 has 1 set aside')).toBeVisible();
        await page.getByText('More to try', { exact: true }).click();
        await page.getByRole('button', { name: 'Hold it in a cart' }).click();
        await expect(page.getByText('Cart 1 holds 1', { exact: true })).toBeVisible();
        await page.getByText('Show the technical details').first().click();
        await page.getByText("The store's history for this item").click();
        await page.getByText('Show the numbers', { exact: true }).click();
        // Every try under "Try to break it", each with its record of what the database did open.
        const rules = page.getByRole('region', { name: 'Try to break it' });
        await rules.getByText('Try to break it', { exact: true }).click();
        for (const name of [
            'Change a past entry',
            'Change a past entry as the owner',
            'Read stock without naming a store',
            /^Write to .+'s history$/,
            'Run the daily check',
        ]) {
            await rules.getByRole('button', { name, exact: true }).click();
        }
        const records = rules.getByText('Show what the database did', { exact: true });
        await expect(records).toHaveCount(5);
        for (const record of await records.all()) await record.click();
        await expect(rules.getByRole('region', { name: 'SQL sent' })).toHaveCount(5);
        expect(await page.evaluate(PAST_THE_EDGE)).toEqual([]);

        const chart = page.locator('.chart').first();
        for (const point of [chart.locator('.hit').last(), chart.locator('.hit').first()]) {
            await point.hover();
            await expect(chart.getByText(HINT)).toBeHidden();
            expect(await page.evaluate(PAST_THE_EDGE)).toEqual([]);
        }

        // At the usual text size, the size the words had on a phone before the chart could narrow.
        // A visitor's larger text draws them larger, though not by as much as the words around them.
        const least = scale === 1 ? 10 : 14;
        const charts = await page.evaluate<{ smallest: number; touching: string[] }[]>(CHART_WORDS);
        expect(charts.length).toBeGreaterThan(0);
        for (const { smallest, touching } of charts) {
            expect(smallest).toBeGreaterThanOrEqual(least);
            expect(touching).toEqual([]);
        }
    });

    test(`the explainer fits its screen, ${at}`, async ({ page }) => {
        await openAt(page, './about/', width, scale);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        expect(await page.evaluate(PAST_THE_EDGE)).toEqual([]);
    });
}

for (const width of [320, 390, 1280]) {
    for (const scale of [1, 2]) {
        const at = `at ${String(width)} pixels and ${String(scale * 100)}% text`;

        test(`a point's numbers cover no chart and move nothing, ${at}`, async ({ page }) => {
            await openAt(page, '.', width, scale);
            await started(page);
            const places = () => page.evaluate<number[]>(PLACES);
            const before = await places();

            for (const chart of await page.locator('.chart').all()) {
                for (const [point, says] of [
                    [chart.locator('.hit').last(), '32 buyers'],
                    [chart.locator('.hit').first(), '1 buyer'],
                ] as const) {
                    await point.hover();
                    const count = chart.getByText(says, { exact: true });
                    await expect(count).toBeVisible();
                    const numbers = await count.locator('..').boundingBox();
                    const plot = await chart.getByRole('img').boundingBox();
                    if (!numbers || !plot) throw new Error('the numbers or the plot have no box');
                    expect(numbers.y + numbers.height).toBeLessThanOrEqual(plot.y);
                    await expect(chart.locator('.crosshair')).toHaveCount(1);
                    expect(await places()).toEqual(before);
                }
            }

            await page.getByText('Show the numbers', { exact: true }).hover();
            await expect(page.locator('.crosshair')).toHaveCount(0);
            await expect(page.getByText(HINT)).toHaveCount(3);
            await expect(page.getByText(HINT).last()).toBeVisible();
            expect(await places()).toEqual(before);
        });
    }
}

/** The text spacing WCAG 1.4.12 asks a page to bear, as a visitor's own style sheet sets it. */
const TEXT_SPACING = `* {
    line-height: 1.5 !important;
    letter-spacing: 0.12em !important;
    word-spacing: 0.16em !important;
}
p {
    margin-bottom: 2em !important;
}`;

test.describe('beside one another', () => {
    // The visitor's style sheet is added to the page as a style tag, which the page's own policy
    // refuses.
    test.use({ bypassCSP: true });

    // Widths where charts share a row and only some of their titles take a second line.
    for (const { width, spaced } of [
        { width: 710, spaced: true },
        { width: 1050, spaced: true },
    ]) {
        const at = `at ${String(width)} pixels${spaced ? ' with wider text spacing' : ''}`;

        test(`each chart's legend sits right under its title's words, ${at}`, async ({ page }) => {
            await page.setViewportSize({ width, height: 900 });
            await page.goto('.');
            await started(page);
            if (spaced) await page.addStyleTag({ content: TEXT_SPACING });
            // Charts in a row share the height of the tallest heading, which a short one must
            // not spread between its title and its legend.
            const gaps = await page.evaluate<
                number[]
            >(`[...document.querySelectorAll('.chart')].map(
                (chart) => {
                    const words = document.createRange();
                    words.selectNodeContents(chart.querySelector('.chart-title'));
                    return Math.round(chart.querySelector('.legend').getBoundingClientRect().top -
                        words.getBoundingClientRect().bottom);
                }
            )`);
            expect(new Set(gaps).size, `the gaps under the titles, ${gaps.join(', ')}`).toBe(1);
        });
    }
});

test("a chart's label names the buyers each number belongs to", async ({ page }) => {
    await page.goto('.');
    await started(page);
    const labels = await page.evaluate<string[]>(
        `[...document.querySelectorAll('.chart svg')].map((svg) => svg.getAttribute('aria-label'))`
    );
    expect(labels).toHaveLength(3);
    for (const label of labels) expect(label).toContain('at 1, 2, 4, 8, 16 and 32 buyers.');
});

/*
 * A link to the live store lands on it once the store has loaded, with no scrolling by hand, and the
 * first step reads "Press 'Place an order' twice". On a phone the button and the answer to the
 * second press are on that first screen, so the step is done without scrolling to find either.
 */
test('keeps the first step and its refusal on the first screen of a phone, at 390 by 844', async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('./#live');
    await started(page);
    const place = page.getByRole('button', { name: 'Place an order' });
    await expect(place).toBeInViewport({ ratio: 1 });
    await place.click();
    // The button is busy until the store has answered and the counts are read again.
    await expect(page.getByRole('list', { name: 'Answers' }).getByRole('listitem')).toHaveCount(1);
    await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    await place.click();
    const refusal = page
        .getByRole('list', { name: 'Answers' })
        .getByText('Order 2 was refused. None are left to sell.');
    await expect(refusal).toBeInViewport({ ratio: 1 });
    await expect(place).toBeInViewport({ ratio: 1 });
});

/*
 * A link to the live store opens on its loading card while Postgres starts, so the visitor waits
 * where the store will be rather than at the top. The database's files are held back until the
 * card has been seen.
 */
test('opens a link to the live store on its loading card while the database starts', async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    let release = () => undefined as void;
    const held = new Promise<void>((resolve) => {
        release = resolve;
    });
    await page.route(/\.wasm$/, async (route) => {
        await held;
        await route.continue();
    });
    await page.goto('./#live');
    await expect(page.getByText("Starting the demo's database in your browser.")).toBeInViewport();
    release();
    await started(page);
    await expect(page.getByRole('button', { name: 'Place an order' })).toBeInViewport({
        ratio: 1,
    });
});

/*
 * Once a link has landed on the live store, a panel above it that grows while the page settles
 * leaves the store in view. The page's own scroll to the store is not a visitor taking over.
 * Scroll anchoring is turned off, as WebKit has none, so the page's own hold is what is tested.
 */
test('holds the live store in view as a panel above it grows after a link lands on it', async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('./#live');
    await started(page);
    await page.evaluate("document.documentElement.style.overflowAnchor = 'none'");
    const heading = page.getByRole('heading', { name: 'Try it yourself' });
    await expect(heading).toBeInViewport();
    await page.evaluate(`(() => {
        const grown = document.createElement('div');
        grown.style.height = '1200px';
        document.querySelector('#live').before(grown);
    })()`);
    await expect(heading).toBeInViewport();
});
