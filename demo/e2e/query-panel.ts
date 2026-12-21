import { expect, type Page } from '@playwright/test';

/** "Write your own query", which every test that opens it finds by its heading. */
const panelOn = (page: Page) => page.getByRole('region', { name: 'Write your own query' });

/** Runs a statement by keyboard, so a control given focus afterwards shows its ring. */
const runByKey = async (page: Page, text: string) => {
    const field = panelOn(page).getByRole('textbox', { name: 'Your query' });
    await field.fill(text);
    await field.press('Tab');
    await expect(panelOn(page).getByRole('button', { name: 'Run it' })).toBeFocused();
    await page.keyboard.press('Enter');
};

/** Waits for each button's colors, which fade as it goes off or on, to settle. */
const settled = (page: Page) =>
    page.evaluate(
        `Promise.allSettled([...document.querySelectorAll('button')].flatMap((button) =>
            button.getAnimations().map((animation) => animation.finished)))`
    );

/** Opens the panel and its queries to try, and leaves the rows of a long answer on show in it. */
export const openWithRows = async (page: Page) => {
    const panel = panelOn(page);
    await panel.getByText('Write your own query', { exact: true }).click();
    await panel.getByText('More queries to try', { exact: true }).click();
    await panel.getByText('How the copy works', { exact: true }).click();
    await runByKey(page, 'select n, null as none from generate_series(1, 40) as n');
    await expect(panel.getByRole('button', { name: 'Show all 40 rows' })).toBeVisible({
        timeout: 20_000,
    });
    await settled(page);
};

/** Runs a query Postgres refuses with a hint, and leaves its error on show in the open panel. */
export const runRefused = async (page: Page) => {
    await runByKey(page, "do $$ begin raise exception 'no' using hint = 'try again'; end $$");
    await expect(panelOn(page).getByText('Show the whole error', { exact: true })).toBeVisible();
};

/** Starts a query with no end in the open panel, and leaves its notice and "Stop" on show. */
export const runEndless = async (page: Page) => {
    await runByKey(page, 'do $$ begin loop end loop; end $$');
    await expect(panelOn(page).getByRole('button', { name: 'Stop' })).toBeVisible();
    await settled(page);
};
