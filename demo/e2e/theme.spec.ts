import { expect, type Page, test } from '@playwright/test';

/*
 * The theme switch last in every footer. The theme is saved for the whole address, so a choice made
 * on the portfolio is the one shown here, and one made here is the one read there.
 */

const theme = (page: Page) =>
    page.getByRole('contentinfo').getByRole('radiogroup', { name: 'Theme' });

const saved = (page: Page) => page.evaluate<string>("localStorage.getItem('theme')");

for (const path of ['./', './about/', './404.html']) {
    test(`the footer of ${path} shows the theme saved, and keeps the one chosen there`, async ({
        page,
    }) => {
        await page.emulateMedia({ colorScheme: 'light' });
        // Saved from another page of the address, as the portfolio saves it.
        await page.goto('./about/');
        await page.evaluate("localStorage.setItem('theme', 'dark')");
        await page.goto(path);
        const choice = (name: string) => theme(page).getByRole('radio', { name });
        await expect(choice('Dark')).toBeChecked();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

        await choice('Dark').press('ArrowLeft');
        await expect(choice('Light')).toBeChecked();
        await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
        expect(await saved(page)).toBe('light');

        await page.goto('./about/');
        await expect(choice('Light')).toBeChecked();
    });
}

/** The switch is in the page from the start, so its room is kept while the script is on its way. */
for (const path of ['./about/', './404.html']) {
    test(`the footer of ${path} keeps its height as the theme switch is attached`, async ({
        page,
    }) => {
        let send = () => undefined as void;
        const held = new Promise<void>((resolve) => {
            send = resolve;
        });
        await page.route(/\/assets\/.*\.js$/, async (route) => {
            await held;
            await route.continue();
        });
        await page.goto(path, { waitUntil: 'commit' });
        const footer = page.getByRole('contentinfo');
        await expect(footer).toBeVisible();
        await expect(page.locator('.dk-strip')).toHaveCSS('border-bottom-style', 'solid');
        const height = async () => (await footer.boundingBox())?.height;
        const before = await height();
        await expect(theme(page)).toHaveCount(0);
        send();
        await expect(theme(page)).toBeVisible();
        expect(await height()).toBe(before);
    });
}
