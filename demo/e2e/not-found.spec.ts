import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, test } from '@playwright/test';

/*
 * The not-found page. GitHub Pages serves the build's 404.html with a status of 404 for any
 * address the site has no page at, at whatever depth was asked for, so each address here is
 * answered the same way.
 */

const ADDRESSES = ['./no-such-page/', './no-such-page/a/b/c'];

/** Answers every address under a folder that is not there as GitHub Pages does. */
const answerUnknown = (page: Page) =>
    page.route('**/no-such-page/**', (route) =>
        route.fulfill({
            status: 404,
            contentType: 'text/html; charset=utf-8',
            path: 'dist/404.html',
        })
    );

const heading = (page: Page) => page.getByRole('heading', { level: 1 });

for (const address of ADDRESSES) {
    test(`${address} says nothing is there, and each way on from it opens its page`, async ({
        page,
        baseURL,
    }) => {
        const asked: string[] = [];
        page.on('request', (request) => asked.push(`${request.resourceType()} ${request.url()}`));
        await answerUnknown(page);
        const answer = await page.goto(address);
        expect(answer?.status()).toBe(404);
        await expect(heading(page)).toHaveText('Nothing at this address');
        await expect(page).toHaveTitle('Nothing at this address, inventory-reservations');
        await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex');
        // The sheet has loaded, since the strip is drawn as a bar with a rule under it.
        await expect(page.locator('.dk-strip')).toHaveCSS('border-bottom-style', 'solid');
        // The page and its sheet, and neither the database nor the visit counter, which would send
        // the address typed. A browser may ask for the site's tab icon by itself.
        const loaded = asked.filter((request) => !request.endsWith('/favicon.ico'));
        expect(loaded.map((request) => request.split(' ')[0])).toEqual(['document', 'stylesheet']);

        const ways = page.getByRole('main').getByRole('link');
        await expect(ways).toHaveText(['Back to the demo', 'How it works']);
        const site = new URL(baseURL ?? '');
        for (const [at, way] of [site.href, new URL('about/', site).href].entries()) {
            await page.goto(address);
            await ways.nth(at).click();
            await expect(page).toHaveURL(way);
            await expect(heading(page)).toBeVisible();
            // The page gone to is told the site it came from and never the address typed.
            expect(await page.evaluate<string>('document.referrer')).toBe(`${site.origin}/`);
        }
    });
}

test('the skip link carries the next Tab past the top to the first way on', async ({
    page,
    isMobile,
}) => {
    test.skip(isMobile, 'a phone has no keyboard focus to show');
    await answerUnknown(page);
    await page.goto('./no-such-page/');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Back to the demo' })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('main').getByRole('link', { name: 'How it works' })).toBeFocused();
});

for (const colorScheme of ['light', 'dark'] as const) {
    test(`passes axe in the ${colorScheme} theme, and fits a narrow screen at twice the text size`, async ({
        page,
    }) => {
        await page.emulateMedia({ colorScheme });
        await answerUnknown(page);
        await page.goto('./no-such-page/');
        // Drawn in the theme asked for, rather than the light one twice.
        const ground = await page.evaluate<string>(
            'getComputedStyle(document.documentElement).colorScheme'
        );
        expect(ground).toContain(colorScheme);
        const session = await page.context().newCDPSession(page);
        for (const [width, scale] of [
            [1280, 1],
            [320, 1],
            [320, 2],
        ] as const) {
            await page.setViewportSize({ width, height: 800 });
            await session.send('Page.setFontSizes', {
                fontSizes: { standard: 16 * scale, fixed: 13 * scale },
            });
            expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
            const wide = await page.evaluate<number>('document.documentElement.scrollWidth');
            expect(wide).toBeLessThanOrEqual(width);
            const size = await page.evaluate<string>(
                'getComputedStyle(document.documentElement).fontSize'
            );
            expect(size, 'the text size the browser draws').toBe(`${String(16 * scale)}px`);
            // Each way on is a target on its own, outside a sentence.
            for (const way of await page.getByRole('main').getByRole('link').all()) {
                expect((await way.boundingBox())?.height).toBeGreaterThanOrEqual(24);
            }
        }
    });
}

test.describe('without script', () => {
    test.use({ javaScriptEnabled: false });

    test('still says nothing is there and leads back to the demo', async ({ page, baseURL }) => {
        await answerUnknown(page);
        await page.goto('./no-such-page/a/b/c');
        await expect(heading(page)).toBeVisible();
        await expect(page.locator('.dk-strip')).toHaveCSS('border-bottom-style', 'solid');
        await page.getByRole('link', { name: 'Back to the demo' }).click();
        await expect(page).toHaveURL(baseURL ?? '');
    });
});
