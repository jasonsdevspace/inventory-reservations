import { attachThemeSwitch } from '@jasonsdevspace/design-kit/controls';
import { DemoFooter, PortfolioStrip, ThemeSwitch } from '@jasonsdevspace/design-kit/react';
import { useEffect, useRef } from 'react';

/**
 * The two pieces of chrome that say whose demo this is, the design kit's strip above the page and
 * its footer below it, with this demo's links in them.
 *
 * The strip answers the questions a visitor has on landing, who made this, what it shows and where
 * the code is, and nothing more. The footer is the exit after a long scroll: a line of links, then
 * what the site counts of a visit and the way to the privacy notice that says it in full, then the
 * theme switch.
 */

export const REPO_URL = 'https://github.com/jasonsdevspace/inventory-reservations';
export const DECISIONS_URL = `${REPO_URL}/tree/main/docs/decisions`;
export const BENCHMARK_URL = `${REPO_URL}/blob/main/docs/benchmarks/results.md`;
/** The explainer, beside the demo wherever the demo is served from. */
export const ABOUT_URL = './about/';
/**
 * The portfolio's privacy notice, which covers the demo, since the demo counts its visits under the
 * portfolio's site and keeps nothing on the device but the theme, which is the portfolio's own.
 */
export const PRIVACY_URL = 'https://jasonsdevspace.com/privacy/';
/** What the site counts of a visit, before the footer's link to the privacy notice. */
export const PRIVACY_NOTICE =
    'The site counts visits with Plausible, without a cookie, and never counts a browser that sends Global Privacy Control.';

export const Strip = () => <PortfolioStrip about={ABOUT_URL} source={REPO_URL} />;

/**
 * The footer, with the switch's line for a visitor without script left empty, since a script draws
 * the page and the line could never be read.
 */
export const Footer = () => {
    const theme = useRef<HTMLDivElement>(null);
    useEffect(() => (theme.current ? attachThemeSwitch(theme.current) : undefined), []);
    return (
        <DemoFooter
            about={ABOUT_URL}
            source={REPO_URL}
            links={[
                { href: DECISIONS_URL, children: 'Decision records' },
                { href: BENCHMARK_URL, children: 'Benchmark results' },
            ]}
            privacy={PRIVACY_URL}
            notice={PRIVACY_NOTICE}
            tools={<ThemeSwitch ref={theme} waits noscript="" />}
        />
    );
};
