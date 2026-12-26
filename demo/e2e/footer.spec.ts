import { readdirSync } from 'node:fs';
import { sep } from 'node:path';

import { expect, test } from '@playwright/test';

/*
 * The footer at the end of every page the build serves: a line of links, then what the site counts
 * of a visit and a link to the portfolio's privacy notice, with no sentence of whose work this is,
 * which the strip above already says, then the theme switch.
 */

/**
 * Every page the build serves, as the address it is served at relative to the demo. Each is an HTML
 * file in the build the preview serves, so a page the build adds is walked too, and a file the
 * build never writes is not.
 */
const PAGES = readdirSync(new URL('../dist/', import.meta.url), { recursive: true })
    .map((path) => path.toString().split(sep).join('/'))
    .filter((path) => path.endsWith('.html'))
    .map((path) => `./${path.replace(/index\.html$/, '')}`)
    .sort();

test('walks the demo, the explainer and the not-found page', () => {
    expect(PAGES).toEqual(expect.arrayContaining(['./', './404.html', './about/']));
});

for (const path of PAGES) {
    test(`ends ${path} on the footer's links, its notice and the theme switch`, async ({
        page,
    }) => {
        await page.goto(path);
        const footer = page.getByRole('contentinfo');
        await expect(footer).toBeVisible();
        await expect(footer).not.toContainText(/portfolio project/i);

        const lines = footer.locator('p');
        await expect(lines).toHaveCount(2);
        // The demo's own footer adds the records and the results, which its opening leaves out.
        await expect(lines.nth(0).getByRole('link')).toHaveText([
            'How it works',
            'Source on GitHub',
            'MIT license',
            ...(path === './' ? ['Decision records', 'Benchmark results'] : []),
        ]);
        const notice = lines.nth(1);
        await expect(notice).toHaveText(
            'The site counts visits with Plausible, without a cookie, and never counts a browser ' +
                'that sends Global Privacy Control. Privacy'
        );
        const privacy = notice.getByRole('link');
        await expect(privacy).toHaveText('Privacy');
        await expect(privacy).toHaveAttribute('href', 'https://jasonsdevspace.com/privacy/');
        await expect(privacy).not.toHaveAttribute('aria-current');

        const theme = footer.getByRole('radiogroup', { name: 'Theme' });
        await expect(theme.getByRole('radio')).toHaveCount(3);
        await expect(footer.locator('> :not(noscript)').last()).toHaveClass('dk-theme-switch');
    });
}
