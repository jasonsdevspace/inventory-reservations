import { readFileSync } from 'node:fs';

import { expect, type Page, test } from '@playwright/test';

/*
 * Every label the page on how it works, the README and the accessibility statement quote is in the
 * running page, so a reader told to press a button finds it. The page is read rather than its
 * source, so a label only left in a comment fails here. One behind a closed disclosure counts.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

/**
 * The labels a document quotes, a capital first, with its fenced code and tags out and its lines
 * joined.
 */
const quotedIn = (text: string) => {
    const words = text
        .replaceAll(/```[\s\S]*?```/g, '')
        .replaceAll(/<[^>]*>/g, ' ')
        .replaceAll(/\s+/g, ' ');
    return [...new Set([...words.matchAll(/"([A-Z][^"]{2,60})"/g)].map(([, label = '']) => label))];
};

/** Every heading, summary, button and choice on the page, a choice without the hint beside it. */
const labelsOn = (page: Page) =>
    page.evaluate<string[]>(`
        [...document.querySelectorAll('h1, h2, h3, h4, summary, button, legend, label')].map((each) => {
            const label = each.cloneNode(true);
            for (const hint of label.querySelectorAll('.dk-choice-hint')) hint.remove();
            return label.textContent.replace(/\\s+/g, ' ').trim();
        })
    `);

for (const { document, text } of [
    { document: 'the page on how it works', text: read('about/index.html') },
    { document: 'the README', text: read('../README.md') },
    {
        // What follows quotes the issue template's fields, not the page's labels.
        document: 'the accessibility statement',
        text: read('../docs/ACCESSIBILITY.md').split('## Reporting a barrier')[0] ?? '',
    },
]) {
    test(`shows every label ${document} quotes`, async ({ page }) => {
        const quoted = quotedIn(text);
        expect(quoted.length).toBeGreaterThan(0);
        // "Write your own query" draws its controls once it is opened, as a link to it opens it.
        await page.goto('./#query');
        await expect(page.getByRole('button', { name: 'Run it' })).toBeVisible({
            timeout: 60_000,
        });
        const labels = await labelsOn(page);
        expect(quoted.filter((label) => !labels.includes(label))).toEqual([]);
    });
}
