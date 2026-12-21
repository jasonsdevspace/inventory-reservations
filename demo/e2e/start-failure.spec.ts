import { expect, type Page, type Route, test } from '@playwright/test';

/*
 * What a visitor sees when Postgres cannot start. Each file it starts from, the saved database
 * included, is failed in turn, and the page has to say so, in words, in a region a screen reader
 * announces, with the parts that need no database still working. A file that is only slow still
 * starts the demo.
 */

const FILES = ['pglite-*.wasm', 'postgres-*.data', 'store-*.data'];

const FAILURES = [
    {
        how: 'is lost with the connection',
        fail: (route: Route) => route.abort('connectionreset'),
        says: 'a file it needs did not arrive. Check your connection, then reload the page',
    },
    {
        how: 'answers 404',
        fail: (route: Route) => route.fulfill({ status: 404, body: 'Not found' }),
        says: "a file it needs is missing from the site. Reload the page, and if that doesn't help, try again later",
    },
    {
        how: 'answers 503',
        fail: (route: Route) => route.fulfill({ status: 503, body: 'Unavailable' }),
        says: 'the site answered with error 503 for a file it needs. Wait a minute, then reload the page',
    },
    {
        how: 'arrives short',
        fail: async (route: Route) => {
            const response = await route.fetch();
            const body = (await response.body()).subarray(0, 50_000);
            const type = response.headers()['content-type'] ?? '';
            await route.fulfill({ status: 200, headers: { 'content-type': type }, body });
        },
        says: 'a file it needs arrived damaged. Reload the page to try again',
    },
];

/** The message's region, which is on the page, and empty, before there is anything to say. */
const message = (page: Page) => page.locator('#live [role="alert"]');

for (const { how, fail, says } of FAILURES) {
    test(`says why Postgres could not start when a file ${how}`, async ({ page }) => {
        for (const file of FILES) {
            await test.step(file, async () => {
                let release = () => {};
                const held = new Promise<void>((resolve) => (release = resolve));
                await page.route(`**/${file}`, async (route) => {
                    await held;
                    await fail(route);
                });
                await page.goto('.');
                // A screen reader announces what arrives in a live region that was already there.
                await expect(page.getByText(/^Starting the demo's database/)).toBeVisible();
                await expect(message(page)).toBeAttached();
                await expect(message(page)).toHaveText('');
                await page.evaluate(
                    `document.querySelector('#live [role="alert"]').dataset.before = 'yes'`
                );

                release();
                await expect(message(page)).toContainText(
                    `Postgres, the demo's database, could not start: ${says}. "Two shoppers, one item" and "What each protection costs" still work.`
                );
                await expect(message(page)).toHaveAttribute('data-before', 'yes');
                await expect(page.getByText(/^Starting the demo's database/)).toHaveCount(0);

                await page.getByRole('button', { name: 'Next step' }).click();
                await expect(page.getByText(/^Step 2 of/).filter({ visible: true })).toBeVisible();
                await expect(page.getByRole('img', { name: /^Hot item/ }).first()).toBeVisible();
                await page.unroute(`**/${file}`);
            });
        }
    });
}

test('starts once a slow file arrives, each file downloaded once', async ({ page }) => {
    const asked: string[] = [];
    page.on('request', (request) => {
        if (/\.(wasm|data)$/.test(request.url())) asked.push(request.url());
    });
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/${FILES[0] ?? ''}`, async (route) => {
        await held;
        await route.continue();
    });
    await page.goto('.');
    await page.waitForLoadState('load');
    await expect.poll(() => asked.length).toBe(FILES.length);
    await expect(page.getByText(/^Starting the demo's database/)).toBeVisible();

    release();
    await expect(page.getByRole('region', { name: 'The last item' })).toBeVisible({
        timeout: 60_000,
    });
    expect(new Set(asked).size).toBe(FILES.length);
    expect(asked).toHaveLength(FILES.length);
});

test('keeps focus on the card, by name, when a failed start takes its link away', async ({
    page,
}) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route(`**/${FILES[0] ?? ''}`, async (route) => {
        await held;
        await route.fulfill({ status: 404, body: 'Not found' });
    });
    await page.goto('.');
    await page.getByRole('link', { name: 'read how it works' }).focus();

    release();
    await expect(message(page)).toContainText("Postgres, the demo's database, could not start");
    await expect(page.getByRole('region', { name: 'Try it yourself' })).toBeFocused();
});
