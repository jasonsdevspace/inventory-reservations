import { expect, type Page, test } from '@playwright/test';

import { openWithRows, runEndless, runRefused } from './query-panel.js';

/*
 * What a visitor needs to see of the controls, drawn by design-kit in the demo's palette. In
 * both themes, each button's, text field's and radio's edge holds 3:1 against what it sits on and
 * against its own fill, and a button that is off is drawn in colors of its own rather than faded
 * to whatever is behind it. In the light theme, each link and control the keyboard reaches shows
 * the accent ring.
 *
 * Measured in the page, as the browser draws it. The tests' own types have no DOM, so the
 * measuring is written as the page's script.
 */

const THEMES = ['light', 'dark'] as const;

/** The page in the theme given, as the portfolio's saved choice sets it. */
const visitIn = async (page: Page, theme: (typeof THEMES)[number], path = '.') => {
    await page.addInitScript((saved) => localStorage.setItem('theme', saved), theme);
    await page.goto(path);
};

/*
 * The contrast WCAG defines between two colors the browser has computed, and the color an
 * element sits on, found by walking up to the first ancestor with a background drawn.
 */
const MEASURE = `
    const channels = (color) => color.match(/[\\d.]+/g).slice(0, 3).map(Number);
    const luminance = (color) => {
        const [r, g, b] = channels(color).map((value) => {
            const c = value / 255;
            return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => {
        const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
        return (high + 0.05) / (low + 0.05);
    };
    const behind = (element) => {
        for (let at = element.parentElement; at; at = at.parentElement) {
            const color = getComputedStyle(at).backgroundColor;
            if (!/rgba\\(.*,\\s*0\\)$/.test(color) && color !== 'transparent') return color;
        }
        return getComputedStyle(document.body).backgroundColor;
    };
`;

/*
 * Each kind of control's weakest edge, against what it sits on and against its own fill. A control
 * with no ground of its own takes the ground behind it as its fill. Where its border is transparent
 * or the color of its fill, as an accent button's is, the fill is its edge, held against what it
 * sits on. The skip link shows only while it has focus, so its edge is its focus ring then.
 */
const weakestEdges = (page: Page) =>
    page.evaluate<Record<string, number>>(`(() => {
        ${MEASURE}
        const clear = (color) => /rgba\\(.*,\\s*0\\)$/.test(color) || color === 'transparent';
        const weakest = {};
        // A radio is drawn by the browser, with no border the page can read, so its edge is
        // measured from the picture of it below.
        const controls = "button, input:not([type='radio']), textarea, .dk-skip, a.dk-button";
        for (const element of document.querySelectorAll(controls)) {
            const skip = element.classList.contains('dk-skip');
            if (skip) element.focus();
            const style = getComputedStyle(element);
            const off = element.disabled || element.getAttribute('aria-disabled') === 'true';
            if (style.display === 'none' || off) continue;
            const kind = element.className ? '.' + element.className.split(' ')[0] : '';
            const name = element.tagName.toLowerCase() + kind;
            const ground = behind(element);
            const fill = clear(style.backgroundColor) ? ground : style.backgroundColor;
            const border = style.borderTopColor;
            const edge = skip
                ? contrast(style.outlineColor, ground)
                : clear(border) || border === fill
                  ? contrast(fill, ground)
                  : Math.min(contrast(border, ground), contrast(border, fill));
            if (skip) element.blur();
            weakest[name] = Math.min(weakest[name] ?? Infinity, Math.round(edge * 100) / 100);
        }
        return weakest;
    })()`);

/*
 * Each radio's edge, as the browser paints it, since a radio's ring and its fill when chosen are
 * drawn by the browser and no style the page can read gives their color. The radio's picture is
 * read pixel by pixel, and its edge is the pixel that stands furthest from the ground it sits on.
 * Smoothing only blends the edge toward that ground, so the figure never reads above the color the
 * browser drew. The footer's theme switch draws its choices as words, with each radio transparent
 * over its word, so it is left out.
 */
const radioEdges = async (page: Page) => {
    const radios = await page.locator("main input[type='radio']").all();
    const edges: Record<string, number> = {};
    for (const [index, radio] of radios.entries()) {
        const picture = (await radio.screenshot()).toString('base64');
        const name = `radio ${(await radio.getAttribute('value')) ?? String(index)}`;
        edges[name] = await page.evaluate<number>(`(async () => {
            ${MEASURE}
            const image = new Image();
            image.src = 'data:image/png;base64,${picture}';
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = image.width;
            canvas.height = image.height;
            const context = canvas.getContext('2d');
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, image.width, image.height);
            const ground = behind(document.querySelectorAll("main input[type='radio']")[${index}]);
            let edge = 1;
            for (let at = 0; at < data.length; at += 4) {
                const pixel = 'rgb(' + data[at] + ', ' + data[at + 1] + ', ' + data[at + 2] + ')';
                edge = Math.max(edge, contrast(pixel, ground));
            }
            return Math.round(edge * 100) / 100;
        })()`);
    }
    return edges;
};

for (const theme of THEMES) {
    test(`draws every button's and field's edge at 3:1 or more in the ${theme} theme`, async ({
        page,
    }) => {
        await visitIn(page, theme);
        await expect(
            page.getByRole('region', { name: 'Try it yourself' }).getByRole('region', {
                name: 'The last item',
            })
        ).toBeVisible({ timeout: 60_000 });
        // The race's second choice and the store's radios each sit in a closed disclosure, so both
        // are opened to be measured.
        await page.getByText('Compare another approach').click();
        await page.getByText('More to try', { exact: true }).click();
        await openWithRows(page);
        const demo = await weakestEdges(page);
        expect(demo).toHaveProperty(['textarea.dk-textarea']);
        const radios = await radioEdges(page);
        await runEndless(page);
        const running = await weakestEdges(page);
        // The store and the item are each a set of radios, one of them chosen.
        expect(Object.keys(radios).length).toBeGreaterThan(3);
        // The explainer's button to open the demo is a link drawn as a button.
        await page.goto('./about/');
        const about = await weakestEdges(page);
        expect(about).toHaveProperty(['a.dk-button']);
        const weak = [demo, running, radios, about]
            .flatMap((each) => Object.entries(each))
            .filter(([, edge]) => edge < 3);
        expect(weak).toEqual([]);
    });

    test(`draws a button that is off in its own colors in the ${theme} theme`, async ({ page }) => {
        await visitIn(page, theme);
        const race = page.getByRole('region', { name: 'Two shoppers, one item' });
        const next = race.getByRole('button', { name: 'Next step' });
        for (let step = 0; step < 8 && (await next.isEnabled()); step += 1) await next.click();
        await expect(next).toHaveAttribute('aria-disabled', 'true');
        // An accent button's ground fades out as it turns off, so its colors are read once drawn.
        await page.evaluate(
            `Promise.all([...document.querySelectorAll('button')].flatMap((button) =>
                button.getAnimations().map((animation) => animation.finished)))`
        );
        const off = await page.evaluate<
            { label: string; opacity: string; text: number }[]
        >(`(() => {
            ${MEASURE}
            return [...document.querySelectorAll('button[aria-disabled="true"]')].map((button) => {
                const style = getComputedStyle(button);
                const ground = /rgba\\(.*,\\s*0\\)$/.test(style.backgroundColor)
                    ? behind(button)
                    : style.backgroundColor;
                return {
                    label: button.textContent.trim(),
                    opacity: style.opacity,
                    text: contrast(style.color, ground),
                };
            });
        })()`);
        const drawn = off.find(({ label }) => label === 'Next step');
        // Faded, its colors would be whatever shows through, so it is drawn whole, its
        // label still readable.
        expect(drawn?.opacity).toBe('1');
        expect(drawn?.text).toBeGreaterThanOrEqual(4.5);
    });
}

test('makes "Next step" the race\'s one accent button', async ({ page }) => {
    await visitIn(page, 'light');
    const fills = await page.evaluate<{ accent: string; buttons: Record<string, string> }>(`(() => {
        const probe = document.createElement('i');
        probe.style.backgroundColor = 'var(--dk-accent)';
        document.body.append(probe);
        const accent = getComputedStyle(probe).backgroundColor;
        probe.remove();
        const buttons = {};
        for (const button of document.querySelectorAll('#race button')) {
            buttons[button.textContent.trim()] = getComputedStyle(button).backgroundColor;
        }
        return { accent, buttons };
    })()`);
    expect(fills.buttons['Next step']).toBe(fills.accent);
    expect(fills.buttons['Back']).not.toBe(fills.accent);
    expect(fills.buttons['Start over']).not.toBe(fills.accent);
});

test('rings every link and control the keyboard reaches, in the accent color', async ({
    page,
    isMobile,
}) => {
    test.skip(isMobile, 'a phone has no keyboard focus to show');
    await visitIn(page, 'light');
    const accent = await page.evaluate<string>(
        `getComputedStyle(document.documentElement).getPropertyValue('--dk-accent').trim()`
    );
    const accentRgb = await page.evaluate<string>(`(() => {
        const probe = document.createElement('i');
        probe.style.color = ${JSON.stringify(accent)};
        document.body.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
    })()`);
    // The skip link, then the strip's links, then the page's own links and the race's choices,
    // disclosures and buttons.
    const seen = new Set<string>();
    for (let press = 0; press < 12; press += 1) {
        await page.keyboard.press('Tab');
        const ring = await page.evaluate<{ tag: string; style: string; color: string }>(`(() => {
            const element = document.activeElement;
            const style = getComputedStyle(element);
            return {
                tag: element.tagName.toLowerCase(),
                style: style.outlineStyle,
                color: style.outlineColor,
            };
        })()`);
        seen.add(ring.tag);
        expect(ring, `focus stop ${String(press + 1)}`).toEqual({
            tag: ring.tag,
            style: 'solid',
            color: accentRgb,
        });
    }
    expect([...seen].sort()).toEqual(['a', 'button', 'input', 'summary']);
});

test('lets the keyboard skip past the strip to the demo', async ({ page, isMobile }) => {
    test.skip(isMobile, 'a phone has no keyboard focus to show');
    await visitIn(page, 'light');
    await page.keyboard.press('Tab');
    const skip = page.getByRole('link', { name: 'Skip to content' });
    await expect(skip).toBeFocused();
    await expect(skip).toBeInViewport();
    await skip.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
});

/*
 * A disclosure's summary and a link that stands alone, rather than inside a sentence, are targets
 * at least 24 pixels tall, as WCAG asks of a small target. A link inside a sentence keeps its line.
 */
test('makes every summary and standalone link a target at least 24px tall', async ({ page }) => {
    const heights = (selector: string) =>
        page.evaluate<[string, number][]>(
            `[...document.querySelectorAll(${JSON.stringify(selector)})].map((element) => [
                element.textContent.trim(),
                element.getBoundingClientRect().height,
            ])`
        );
    await page.goto('.');
    await expect(
        page.getByRole('region', { name: 'Try it yourself' }).getByRole('region', {
            name: 'The last item',
        })
    ).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Place an order' }).click();
    await expect(page.getByText('Show the technical details')).toBeVisible();
    await openWithRows(page);
    const demo = await heights('summary, main > p > a.dk-button');
    await runRefused(page);
    demo.push(...(await heights('#query summary')));
    expect(demo.map(([label]) => label)).toContain('Show the whole error');
    await page.goto('./about/');
    const about = await heights('.dk-explainer-header a, main > p > a.dk-button');
    expect(demo.length).toBeGreaterThan(2);
    expect(about.length).toBe(2);
    expect([...demo, ...about].filter(([, height]) => height < 24)).toEqual([]);
});

/*
 * The technical details sit in the detail of the callout that answers in the demo's reports,
 * inside its box but outside its message, and the summary keeps the 24 pixel target there, where
 * the callout's text is smaller.
 */
test('draws the technical details inside a report, its summary at least 24px tall', async ({
    page,
}) => {
    await page.goto('.');
    const working = page.getByRole('region', { name: 'Try it yourself' }).getByRole('region', {
        name: 'The last item',
    });
    await expect(working).toBeVisible({ timeout: 60_000 });
    await working.getByRole('button', { name: 'Place an order' }).click();
    const answer = working.getByRole('list', { name: 'Answers' }).getByRole('listitem');
    await expect(answer).toContainText('Order 1 went through, with 1 set aside for it.');
    await expect(answer.locator('.dk-callout-detail summary')).toHaveText(
        'Show the technical details'
    );
    const summary = working.locator('.dk-callout summary', {
        hasText: 'Show the technical details',
    });
    await expect(summary).toBeVisible();
    expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(24);
});

test('keeps what the database did out of every live region under "Try to break it"', async ({
    page,
}) => {
    await page.goto('./#rules');
    const rules = page.getByRole('region', { name: 'Try to break it' });
    const write = rules.getByRole('button', { name: 'Write a bad entry' });
    await expect(write).toBeVisible({ timeout: 60_000 });
    await write.click();
    await expect(
        rules.getByRole('button', { name: 'Fix it with a correcting entry' })
    ).not.toHaveAttribute('aria-disabled', 'true');
    await rules.getByRole('button', { name: 'Run the daily check' }).click();
    const callout = rules.locator('.dk-callout', { hasText: 'A bad entry in the history.' });
    await expect(callout).toBeVisible();

    // The answer is said on the page's status line, so the card holds no live region of its own,
    // and what the database did sits in the callout's detail, after the message.
    await expect(rules.locator('[role=status], [role=alert], [role=log], [aria-live]')).toHaveCount(
        0
    );
    const detail = callout.locator(':scope > .dk-callout-detail');
    await expect(detail.locator('summary')).toHaveText('Show what the database did');
    await detail.locator('summary').click();
    await expect(detail.getByRole('region', { name: 'SQL sent' })).toBeVisible();
    await expect(detail.getByRole('region', { name: 'Postgres said' })).toContainText(
        '"orderId": "by-hand"'
    );
    const summary = detail.locator('summary');
    expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(24);
});

/*
 * The quantity takes a few figures, so its box is no wider than 8rem, the width the demo held it to
 * before the field took its measure itself, on a 320 pixel phone and on a laptop. The field around
 * it grows to hold the button beside the box wherever both fit.
 */
test('keeps the quantity box to 8rem, with its button level on a laptop', async ({ page }) => {
    await page.goto('.');
    const quantity = page.getByRole('spinbutton', { name: 'Quantity' });
    await expect(quantity).toBeVisible({ timeout: 60_000 });
    const field = quantity.locator(
        'xpath=ancestor::*[contains(concat(" ", @class, " "), " dk-field ")][1]'
    );
    await expect(field).toHaveClass(/(^|\s)dk-field-short(\s|$)/);
    const rem = await page.evaluate<number>(
        'parseFloat(getComputedStyle(document.documentElement).fontSize)'
    );
    for (const width of [320, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        expect((await quantity.boundingBox())?.width).toBeLessThanOrEqual(8 * rem);
    }
    const box = await quantity.boundingBox();
    const button = await field.getByRole('button', { name: 'Place an order' }).boundingBox();
    if (!box || !button) throw new Error('the quantity box or its button is not drawn');
    expect(button.x).toBeGreaterThanOrEqual(box.x + box.width);
    expect(Math.abs(button.y + button.height / 2 - (box.y + box.height / 2))).toBeLessThan(1);
});

/*
 * Each report keeps its own place in the list, so what the store returned, left open on one,
 * stays open on that report when a newer one arrives above it, the list's oldest falling away.
 */
test('keeps an open disclosure with its report as newer reports arrive', async ({ page }) => {
    await page.goto('.');
    const working = page.getByRole('region', { name: 'Try it yourself' }).getByRole('region', {
        name: 'The last item',
    });
    await expect(working).toBeVisible({ timeout: 60_000 });
    const order = (n: number) =>
        working
            .getByRole('list', { name: 'Answers' })
            .getByRole('listitem')
            .filter({ hasText: new RegExp(`\\bOrder ${String(n)} (went|was)\\b`) });
    // The list keeps six reports, so the seventh pushes the oldest out.
    const place = working.getByRole('button', { name: 'Place an order' });
    for (let n = 1; n <= 6; n += 1) {
        await place.click();
        await expect(order(n)).toBeVisible();
        // The button is busy until the store has answered and the counts are read again.
        await expect(place).not.toHaveAttribute('aria-disabled', 'true');
    }
    await order(6).getByText('Show the technical details').click();
    await expect(order(6).locator('details')).toHaveAttribute('open', '');
    await working.getByRole('button', { name: 'Place an order' }).click();
    await expect(order(7)).toBeVisible();
    await expect(order(6).locator('details')).toHaveAttribute('open', '');
    await expect(order(7).locator('details')).not.toHaveAttribute('open');
});
