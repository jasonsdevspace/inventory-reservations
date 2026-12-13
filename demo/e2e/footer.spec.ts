import { execFileSync } from 'node:child_process';

import { expect, test } from '@playwright/test';

/*
 * The footer at the end of every page the build serves: a line of links, then what the site counts
 * of a visit and a link to the portfolio's privacy notice, with no sentence of whose work this is,
 * which the strip above already says.
 */

/**
 * Every page the build serves, as the address it is served at relative to the demo. Each is an
 * index.html the demo keeps in git, and asked of git, so a page not yet added is walked too, and a
 * report or a build that writes one of its own is left out.
 */
const PAGES = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '*index.html'],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' }
)
    .split('\n')
    .filter((path) => path.length > 0)
    .map((path) => `./${path.replace(/index\.html$/, '')}`)
    .sort();

test('walks the demo and the explainer', () => {
    expect(PAGES).toEqual(expect.arrayContaining(['./', './about/']));
});

for (const path of PAGES) {
    test(`ends ${path} on the footer's links, then its notice and the link to the privacy notice`, async ({
        page,
    }) => {
        await page.goto(path);
        const footer = page.getByRole('contentinfo');
        await expect(footer).toBeVisible();
        await expect(footer).not.toContainText(/portfolio project/i);

        const lines = footer.locator('p');
        await expect(lines).toHaveCount(2);
        await expect(lines.nth(0).getByRole('link')).toHaveText([
            'How it works',
            'Source on GitHub',
            'MIT license',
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
    });
}
