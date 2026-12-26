import { ThemeSwitch } from '@jasonsdevspace/design-kit/react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Plugin } from 'vite';

/** Where a page written by hand holds design-kit's theme switch, last in its footer. */
const PLACE = '<!-- theme-switch -->';
const LAST = /<!-- theme-switch -->\s*<\/footer>/;

/**
 * A page with its theme switch drawn by design-kit's own component, so no page holds a copy of the
 * markup to drift from the release. The switch keeps its room until the page's entry attaches it,
 * and a visitor without script reads design-kit's line in its place.
 *
 * A page whose footer has no place for the switch, has two or has it anywhere but last fails the
 * build, since the page would otherwise build and only lack the switch. The demo's own page has no
 * footer until React draws it, so it is left as it is.
 */
export const withThemeSwitch = (html: string, path: string): string => {
    const places = html.split(PLACE).length - 1;
    const footers = html.split('<footer').length - 1;
    if (places === 0 && footers === 0) return html;
    if (places !== 1 || footers !== 1 || !LAST.test(html)) {
        throw new Error(`${path} needs ${PLACE} once, last in its footer`);
    }
    const drawn = renderToStaticMarkup(createElement(ThemeSwitch, { waits: true }));
    return html.replace(PLACE, () => drawn);
};

export const themeSwitch = (): Plugin => ({
    name: 'inventory-theme-switch',
    transformIndexHtml: {
        order: 'pre',
        handler: (html, { path }) => withThemeSwitch(html, path),
    },
});
