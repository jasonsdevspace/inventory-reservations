import { DemoFooter, PortfolioStrip } from '@jasonsdevspace/design-kit/react';

/**
 * The two pieces of chrome that say whose demo this is, the design kit's strip above the page and
 * its footer below it, with this demo's links in them.
 *
 * The strip answers the questions a visitor has on landing, who made this, what it shows and where
 * the code is, and nothing more. The footer is the exit after a long scroll and carries the rest.
 */

export const REPO_URL = 'https://github.com/jasonsdevspace/inventory-reservations';
/** The explainer, beside the demo wherever the demo is served from. */
export const ABOUT_URL = './about/';

export const Strip = () => <PortfolioStrip about={ABOUT_URL} source={REPO_URL} />;

export const Footer = () => (
    <DemoFooter name="inventory-reservations" about={ABOUT_URL} source={REPO_URL} />
);
