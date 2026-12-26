import { themeScriptHash } from '@jasonsdevspace/design-kit/vite';
import type { Plugin } from 'vite';

/**
 * A built page's Content Security Policy, as a meta tag right after the charset, since GitHub Pages
 * sends no headers of its own. Everything a page loads comes from its own origin, so the policy
 * allows that, images as data URLs, design-kit's pre-paint theme script by the hash design-kit
 * gives for it, the WebAssembly Postgres runs as, the worker a visitor's own query runs in, and the
 * visit counts' connection to Plausible, and nothing else. design-kit's own plugin puts the script
 * into the page, and the script reads the theme saved for the whole address, on the portfolio or in
 * the footer here, so this page and jasonsdevspace.com switch together. The dev server is left
 * without a policy, since Vite injects its styles and its client inline while it serves.
 *
 * Beside it goes a referrer policy that hands any page the visitor goes on to the site's origin and
 * nothing more. A browser already does that for another site, but the portfolio and the other
 * demos share this origin, and its own default would hand them the page's whole address.
 */
const CHARSET = '<meta charset="utf-8" />';

const POLICY = [
    "default-src 'self'",
    // PGlite compiles its WebAssembly in the page, which a policy refuses unless it says so.
    `script-src 'self' 'wasm-unsafe-eval' ${themeScriptHash}`,
    "style-src 'self'",
    "img-src 'self' data:",
    // The visit counts go to Plausible. Its tracker is bundled with the page, so no script comes
    // from there.
    "connect-src 'self' https://plausible.io",
    // A worker started from its file's address takes no policy from the page, and GitHub Pages
    // sends it none, while one started from a blob: module takes the page's.
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
].join('; ');

/** A page with its policy and its referrer policy right after the charset. */
export const withPolicy = (html: string): string => {
    if (!html.includes(CHARSET)) {
        throw new Error(`a page has no ${CHARSET} to put its policy after`);
    }
    const meta = `<meta http-equiv="Content-Security-Policy" content="${POLICY}" />`;
    const referrer = '<meta name="referrer" content="strict-origin" />';
    // A function, so nothing in the policy reads as a replacement pattern.
    return html.replace(CHARSET, () => `${CHARSET}\n        ${meta}\n        ${referrer}`);
};

export const pagePolicy = (): Plugin => {
    let building = false;
    return {
        name: 'inventory-page-policy',
        configResolved: (config) => {
            building = config.command === 'build';
        },
        transformIndexHtml: {
            order: 'pre',
            handler: (html) => (building ? withPolicy(html) : html),
        },
    };
};
