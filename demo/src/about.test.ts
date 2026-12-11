import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import aboutHtml from '../about/index.html?raw';

/*
 * The explainer tells the demo's story in plain words, and every link in
 * it lands on a section the demo has, by the id the section carries. The
 * labels it quotes are the demo's own, so a renamed button fails here
 * rather than leaving a reader looking for one that is not there.
 */

const ui = fileURLToPath(new URL('./ui/', import.meta.url));
const uiSource = readdirSync(ui)
    .filter((name) => name.endsWith('.tsx'))
    .map((name) => readFileSync(join(ui, name), 'utf8'))
    .join('\n');

const page = aboutHtml;

describe('the explainer', () => {
    it('links only to sections the demo has, by id', () => {
        const fragments = [...page.matchAll(/href="\.\.\/#([a-z-]+)"/g)].map((m) => m[1]);
        expect(fragments.length).toBeGreaterThan(3);
        for (const id of new Set(fragments)) {
            expect(uiSource, id).toContain(`id="${id}"`);
        }
    });

    it('quotes the demo\u2019s own labels', () => {
        // The page is wrapped by its formatter, so a label may break across lines.
        const quoted = [...page.matchAll(/"([^"<>]{3,60})"/g)]
            .map((m) => (m[1] ?? '').replace(/\s+/g, ' '))
            .filter((text) => /^[A-Z]/.test(text) && !text.includes('/'));
        expect(quoted.length).toBeGreaterThan(5);
        for (const label of new Set(quoted)) {
            expect(uiSource, label).toContain(label);
        }
    });

    it('says what is kept and counted in its opening, then links to the privacy notice', () => {
        // The opening is what comes before the first section, read as one line of text.
        const opening = (page.split('<section>')[0] ?? '').replace(/\s+/g, ' ');
        const order = [
            'nothing you try in the demo leaves your machine',
            'Plausible that sets no cookie',
            'It counts nothing when your browser sends Global Privacy Control',
            '<a href="https://jasonsdevspace.com/privacy/">privacy notice</a>',
        ].map((text) => opening.indexOf(text));
        expect(order).not.toContain(-1);
        expect(order).toEqual([...order].sort((a, b) => a - b));
    });

    it('has the landmarks and the headings an audit looks for', () => {
        expect(page).toContain('<html lang="en">');
        expect(page.match(/<h1[ >]/g)).toHaveLength(1);
        expect(page).toContain('<main id="main-content" tabindex="-1" class="dk-explainer">');
        expect(page).toContain('href="#main-content"');
        expect(page).toContain('aria-label="Portfolio"');
        // Each section is unnamed, so it is no landmark, and opens on its heading.
        expect(page).not.toMatch(/<section\s[^>]*aria-label/);
        expect(page.match(/<h2 /g)?.length).toBe(page.match(/<section>/g)?.length);
    });
});
