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
    expect(page.getByRole('region', { name: 'Working with DEMO-1' })).toBeVisible({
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
const HINT = 'Point at or tap the chart for its numbers';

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
        await page.getByRole('button', { name: 'Place an order' }).click();
        await expect(page.getByText('order-1 has 1 reserved')).toBeVisible();
        await page.getByRole('button', { name: 'Hold for checkout' }).click();
        await expect(page.getByText('cart-1 holds 1')).toBeVisible();
        await page.getByText('What the store returned').first().click();
        await page.getByText('Show the numbers').click();
        await page.getByRole('button', { name: /^Try it: Edit it as/ }).click();
        await expect(page.getByText(/Postgres refused it/)).toBeVisible();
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

            await page.getByText('Show the numbers').hover();
            await expect(page.locator('.crosshair')).toHaveCount(0);
            await expect(page.getByText(HINT)).toHaveCount(3);
            await expect(page.getByText(HINT).last()).toBeVisible();
            expect(await places()).toEqual(before);
        });
    }
}
