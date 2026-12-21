import { expect, type Page, test } from '@playwright/test';

/*
 * Every page carries a Content Security Policy that allows only its own origin, images as data
 * URLs, the one inline script, the WebAssembly Postgres runs as, the worker a visitor's own query
 * runs in and a connection to Plausible.
 * Anything a page does that the policy refuses shows up as a violation, so the demo boots and
 * places an order and the explainer and the not-found page open with every violation collected, and
 * none is allowed.
 */

const watch = async (page: Page): Promise<string[]> => {
    const refused: string[] = [];
    page.on('console', (message) => {
        if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
    });
    await page.addInitScript(`
        document.addEventListener('securitypolicyviolation', (event) => {
            console.error(
                'Content Security Policy refused ' + event.violatedDirective + ': ' + event.blockedURI
            );
        });
    `);
    return refused;
};

test('the demo, the explainer and the not-found page run within their policy', async ({ page }) => {
    const refused = await watch(page);

    await page.goto('.');
    const policy = page.locator('meta[http-equiv="Content-Security-Policy"]');
    await expect(policy).toHaveAttribute(
        'content',
        /script-src 'self' 'wasm-unsafe-eval' 'sha256-/
    );
    // The page may connect to Plausible for the visit counts, and to no other origin.
    await expect(policy).toHaveAttribute('content', /connect-src 'self' https:\/\/plausible\.io;/);
    await expect(policy).toHaveAttribute('content', /worker-src 'self' blob:;/);
    const live = page.getByRole('region', { name: 'Try it yourself' });
    await expect(live.getByRole('region', { name: 'The last item' })).toBeVisible({
        timeout: 60_000,
    });
    await live.getByRole('button', { name: 'Place an order' }).click();
    await expect(live.getByText(/^Success: Order 1 went through/)).toBeVisible();

    for (const path of ['./about/', './404.html']) {
        await page.goto(path);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        await expect(page.locator('meta[http-equiv="Content-Security-Policy"]')).toHaveCount(1);
    }

    expect(refused).toEqual([]);
});

/*
 * A worker takes no policy of its own from GitHub Pages, so the one a visitor's query runs in is held
 * to the page's by how it starts. What it tries is tried from a timer, since a browser's debugger,
 * which the test speaks through, may run code from text whatever the policy says.
 */
test("answers a query in a worker held to the page's policy", async ({ page }) => {
    await page.goto('./#query');
    const query = page.getByRole('region', { name: 'Write your own query' });
    await query.getByRole('button', { name: 'Run it' }).click({ timeout: 60_000 });
    await expect(query.getByText('Your query found 1 row.')).toBeVisible({ timeout: 20_000 });

    const [worker] = page.workers();
    const tried = await worker?.evaluate(`new Promise((resolve) => {
        const refused = [];
        addEventListener('securitypolicyviolation', (event) => {
            refused.push(event.effectiveDirective);
        });
        const outcome = (work) =>
            Promise.resolve().then(work).then(() => 'allowed', () => 'refused');
        setTimeout(async () => {
            resolve({
                text: await outcome(() => (0, eval)('1 + 1')),
                built: await outcome(() => new Function('return 1')()),
                elsewhere: await outcome(() => fetch('https://example.com/', { mode: 'no-cors' })),
                code: await outcome(() => import('https://example.com/x.js')),
                refused: refused.filter((each) => each === 'connect-src'),
            });
        });
    })`);
    expect(tried).toEqual({
        text: 'refused',
        built: 'refused',
        elsewhere: 'refused',
        code: 'refused',
        refused: ['connect-src'],
    });
    await query.getByRole('button', { name: 'Run it' }).click();
    await expect(query.getByText('Your query found 1 row.')).toBeVisible();
});

test('hands the next page the site and nothing more of the address', async ({ page }) => {
    await page.goto('./?from=a-link#rules');
    await expect(page.locator('meta[name="referrer"]')).toHaveAttribute('content', 'strict-origin');
    await page.evaluate(`(() => {
        const link = document.createElement('a');
        link.href = 'about/';
        document.body.append(link);
        link.click();
    })()`);
    await page.waitForURL(/about\/$/);
    const referrer = await page.evaluate<string>('document.referrer');
    expect(referrer).toBe(`${new URL(page.url()).origin}/`);
});
