import { describe, expect, it } from 'vitest';

import notFoundHtml from '../404.html?raw';
import aboutHtml from '../about/index.html?raw';
import indexHtml from '../index.html?raw';
import { withThemeSwitch } from './theme-switch.js';

const PLACE = '<!-- theme-switch -->';
const FOOTER = '<footer class="dk-footer">';

describe("the theme switch in a page's footer", () => {
    it.each([
        ['the explainer', aboutHtml],
        ['the not-found page', notFoundHtml],
    ])('is drawn last in %s, keeping its room, with a line for no script', (_, html) => {
        const page = withThemeSwitch(html, 'page.html');
        expect(page).not.toContain(PLACE);
        const footer = page.slice(page.indexOf(FOOTER), page.indexOf('</footer>'));
        const last = footer.slice(footer.lastIndexOf('</p>\n') + '</p>\n'.length).trim();
        expect(last).toMatch(/^<div class="dk-theme-switch" hidden="" data-waits="">/);
        expect(last).toMatch(/<\/div><noscript><p[^>]*>[^<]+<\/p><\/noscript>$/);
    });

    it('leaves the demo\u2019s own page as it is, since React draws its footer', () => {
        expect(withThemeSwitch(indexHtml, '/index.html')).toBe(indexHtml);
    });

    it.each([
        ['is missing', `${FOOTER}<p>Links</p></footer>`],
        ['is there twice', `${FOOTER}${PLACE}${PLACE}</footer>`],
        ['is not last', `${FOOTER}${PLACE}<p>Links</p></footer>`],
        ['is outside the footer', `${PLACE}${FOOTER}<p>Links</p></footer>`],
        ['is in a page with no footer', PLACE],
    ])('fails the build where its place %s', (_, html) => {
        expect(() => withThemeSwitch(html, '/about/index.html')).toThrow(
            '/about/index.html needs <!-- theme-switch --> once, last in its footer'
        );
    });
});
