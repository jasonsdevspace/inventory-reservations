import {
    DemoFooter,
    GITHUB_PROFILE_URL,
    PORTFOLIO_URL,
    PortfolioStrip,
    SkipLink,
} from '@jasonsdevspace/design-kit/react';
import { THEME_PLACEHOLDER } from '@jasonsdevspace/design-kit/vite';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import notFoundHtml from '../../404.html?raw';
import aboutHtml from '../../about/index.html?raw';
import indexHtml from '../../index.html?raw';
import { App } from './App.js';
import {
    ABOUT_URL,
    BENCHMARK_URL,
    DECISIONS_URL,
    PRIVACY_NOTICE,
    PRIVACY_URL,
    REPO_URL,
} from './Portfolio.js';

/*
 * The strip, the footer and the skip link say whose demo this is, and they are design-kit's. The
 * demo draws them from its components, and the explainer and the not-found page, which have no
 * React, write the same markup by hand, so each is held here to what the components draw for it.
 * The theme switch is left out of that, since the build fills it in from its component. Rendered to
 * markup with no browser, which is enough to hold the links, their words, their order and the
 * landmarks they sit in.
 */

const LICENSE_URL = `${REPO_URL}/blob/main/LICENSE`;

/** The first element with the class given, from its opening tag to its closing one. */
const piece = (html: string, tag: string, className: string): string =>
    new RegExp(`<${tag} class="${className}"[^>]*>[\\s\\S]*?</${tag}>`).exec(html)?.[0] ?? '';

/** Each link in markup as its address, whether it marks the current page, and its words. */
const links = (html: string) =>
    [...html.matchAll(/<a\s([^>]*)>([\s\S]*?)<\/a\s*>/g)].map(
        ([, attributes = '', words = '']) => ({
            href: /href="([^"]+)"/.exec(attributes)?.[1],
            current: /aria-current="([^"]+)"/.exec(attributes)?.[1],
            words: words.replace(/\s+/g, ' ').trim(),
        })
    );

/**
 * The words between the tags, read as the page draws them, with no space between two tags or at
 * either end of a paragraph. A space that does not break, written as `&nbsp;` by hand, is kept
 * apart from the spaces that do.
 */
const words = (html: string) =>
    html
        .replace(/>\s+</g, '><')
        .replace(/\s*(<\/?p\b[^>]*>)\s*/g, '$1')
        .split(/<[^>]*>/)
        .join('')
        .replaceAll('&nbsp;', '\u00a0')
        .replace(/[^\S\u00a0]+/g, ' ')
        .trim();

/** Each paragraph in markup, as its words. */
const lines = (html: string) =>
    [...html.matchAll(/<p[\s>][\s\S]*?<\/p>/g)].map(([line]) => words(line));

/** Each paragraph in markup, as the classes it takes, so a line the kit spaces is written so too. */
const lineClasses = (html: string) =>
    [...html.matchAll(/<p(\s[^>]*)?>/g)].map(
        ([, attributes = '']) => /class="([^"]*)"/.exec(attributes)?.[1] ?? ''
    );

describe('whose demo this is', () => {
    const html = renderToStaticMarkup(createElement(App));

    it('says so first, in the kit strip with the explainer and the source', () => {
        const strip = piece(html, 'nav', 'dk-strip-links');
        expect(links(strip)).toEqual([
            { href: PORTFOLIO_URL, current: undefined, words: 'Jason Poteet' },
            { href: ABOUT_URL, current: undefined, words: 'How it works' },
            { href: REPO_URL, current: undefined, words: 'Source on GitHub' },
        ]);
        expect(strip).toContain('aria-label="Portfolio"');
        // Each link opens in the same tab, as every link on the page does.
        expect(strip).not.toContain('target=');
        expect(html.indexOf('class="dk-skip"')).toBeLessThan(html.indexOf('class="dk-strip"'));
        expect(html.indexOf('class="dk-strip"')).toBeLessThan(html.indexOf('<main'));
    });

    it('opens with the problem in plain words, with How it works its one link', () => {
        // The opening is everything in the page before the race, its first panel.
        const opening = html.slice(html.indexOf('<main'), html.indexOf('<section'));
        expect(links(opening)).toEqual([
            { href: ABOUT_URL, current: undefined, words: 'How it works' },
        ]);
        expect(words(opening)).toMatch(/two shoppers/i);
        expect(words(opening)).toMatch(/the last item/);
        expect(words(opening)).not.toMatch(/ledger|append-only|postgres/i);
        // The repository's name is the small line above the heading, never the heading itself.
        expect(opening.indexOf('>inventory-reservations</p>')).toBeGreaterThan(-1);
        expect(opening.indexOf('>inventory-reservations</p>')).toBeLessThan(opening.indexOf('<h1'));
    });

    it('gives the records and the benchmark results a line for engineers above the benchmark', () => {
        const above = html.slice(0, html.indexOf('<section class="dk-panel" id="benchmark"'));
        const line = [...above.matchAll(/<p[\s>][\s\S]*?<\/p>/g)].at(-1)?.[0] ?? '';
        expect(words(line)).toMatch(/^For engineers/);
        expect(links(line)).toEqual([
            { href: DECISIONS_URL, current: undefined, words: 'decision records' },
            { href: BENCHMARK_URL, current: undefined, words: 'benchmark results' },
        ]);
    });

    it('titles and describes the page as its heading and opening do', () => {
        const heading = words(/<h1[^>]*>[\s\S]*?<\/h1>/.exec(html)?.[0] ?? '');
        expect(heading).not.toBe('');
        expect(/<title>([^<]*)<\/title>/.exec(indexHtml)?.[1]).toBe(heading);
        const description = /<meta\s+name="description"\s+content="([^"]*)"/.exec(indexHtml)?.[1];
        expect(description).toMatch(/^When two shoppers buy the last item/);
        expect(description).not.toMatch(/ledger|append-only|postgres/i);
    });

    it('ends with the design-kit footer, its links, its notice and the theme switch', () => {
        const footer = piece(html, 'footer', 'dk-footer');
        expect(html.indexOf('<footer class="dk-footer"')).toBeGreaterThan(html.indexOf('</main>'));
        // A line of links, then the notice and its link, with no sentence of whose work this is,
        // which the strip already says. Each dot between the links is held to the link before it
        // by a space that does not break.
        expect(lines(footer)).toEqual([
            'How it works\u00a0· Source on GitHub\u00a0· MIT license\u00a0· Decision records\u00a0· Benchmark results',
            `${PRIVACY_NOTICE} Privacy`,
        ]);
        expect(PRIVACY_NOTICE).toBe(
            'The site counts visits with Plausible, without a cookie, and never counts a browser ' +
                'that sends Global Privacy Control.'
        );
        expect(words(footer)).not.toMatch(/portfolio project/i);
        expect(links(footer)).toEqual([
            { href: ABOUT_URL, current: undefined, words: 'How it works' },
            { href: REPO_URL, current: undefined, words: 'Source on GitHub' },
            { href: LICENSE_URL, current: undefined, words: 'MIT license' },
            { href: DECISIONS_URL, current: undefined, words: 'Decision records' },
            { href: BENCHMARK_URL, current: undefined, words: 'Benchmark results' },
            { href: PRIVACY_URL, current: undefined, words: 'Privacy' },
        ]);
        // The portfolio and the profile are the strip's to link, from its first link.
        expect(footer).not.toContain(`href="${PORTFOLIO_URL}"`);
        expect(footer).not.toContain(`href="${GITHUB_PROFILE_URL}"`);
        expect(PRIVACY_URL).toBe('https://jasonsdevspace.com/privacy/');
        // The switch is last, and keeps its room until it is attached.
        expect(footer.slice(footer.lastIndexOf('</p>'))).toMatch(
            /^<\/p><div class="dk-theme-switch" hidden="" data-waits="">[\s\S]*<\/div><\/footer>$/
        );
    });
});

/*
 * The pages written by hand, with the addresses each writes for the pages beside it. The explainer
 * links to itself from where it is, and the not-found page, served at any depth, from the folder the
 * site is served under.
 */
for (const { page, html, about, current } of [
    { page: 'the explainer', html: aboutHtml, about: './', current: 'about' },
    {
        page: 'the not-found page',
        html: notFoundHtml,
        about: '%BASE_URL%about/',
        current: undefined,
    },
] as const) {
    describe(page, () => {
        // What the kit's components draw for the page.
        const kit = renderToStaticMarkup(
            createElement('div', null, [
                createElement(SkipLink, { key: 'skip' }),
                createElement(PortfolioStrip, {
                    key: 'strip',
                    about,
                    source: REPO_URL,
                    ...(current && { current }),
                }),
                createElement(DemoFooter, {
                    key: 'footer',
                    about,
                    source: REPO_URL,
                    privacy: PRIVACY_URL,
                    notice: PRIVACY_NOTICE,
                    ...(current && { current }),
                }),
            ])
        );

        for (const [what, tag, className] of [
            ['skip link', 'a', 'dk-skip'],
            ['strip', 'nav', 'dk-strip-links'],
            ['footer', 'footer', 'dk-footer'],
        ] as const) {
            it(`writes the ${what} the kit draws`, () => {
                const drawn = piece(kit, tag, className);
                const written = piece(html, tag, className);
                expect(drawn).not.toBe('');
                expect(words(written)).toBe(words(drawn));
                expect(lines(written)).toEqual(lines(drawn));
                expect(lineClasses(written)).toEqual(lineClasses(drawn));
                expect(links(written)).toEqual(links(drawn));
            });
        }

        it('opens every strip link in the same tab', () => {
            const strip = piece(html, 'nav', 'dk-strip-links');
            expect(strip).not.toBe('');
            expect(strip).not.toContain('target=');
        });

        it('sits the strip in the kit strip, after the skip link and before the page', () => {
            expect(html.indexOf('class="dk-skip"')).toBeLessThan(
                html.indexOf('<div class="dk-strip">')
            );
            expect(html.indexOf('<div class="dk-strip">')).toBeLessThan(html.indexOf('<main'));
        });
    });
}

it('the not-found page starts every link from the folder the site is served under', () => {
    // The build leaves a link's address as it is written, so one written from the page or from the
    // domain works on this machine and leads nowhere on the live site.
    const hrefs = links(notFoundHtml).map(({ href }) => href);
    expect(hrefs.length).toBeGreaterThan(0);
    expect(
        hrefs.filter((href) => !/^(?:%BASE_URL%|https:\/\/|#main-content$)/.test(href ?? ''))
    ).toEqual([]);
});

describe('the theme saved for the whole address', () => {
    it('is set before the first paint on every page, by the kit script in the head', () => {
        for (const page of [indexHtml, aboutHtml, notFoundHtml]) {
            expect(page.indexOf(THEME_PLACEHOLDER)).toBeGreaterThan(-1);
            expect(page.indexOf(THEME_PLACEHOLDER)).toBeLessThan(page.indexOf('</head>'));
        }
    });
});
