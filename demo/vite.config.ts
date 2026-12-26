/// <reference types="vitest/config" />
import { fileURLToPath } from 'node:url';

import { browserFloor, themeScriptPlugin } from '@jasonsdevspace/design-kit/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

import { failOnWarning } from './src/build-logs.js';
import { pagePolicy } from './src/page-policy.js';
import { savedCopy } from './src/saved-copy.js';
import { themeSwitch } from './src/theme-switch.js';

/*
 * The demo imports the service's own modules from ../src rather than copies
 * of them, so the file server is allowed to reach the parent directory.
 *
 * PGlite ships its own WebAssembly and data files and loads them relative to
 * itself, which the dependency optimizer would break by moving the module.
 *
 * The page starts Postgres from a database saved in advance, which saved-copy.ts makes with the
 * service's own schema and roles. It writes in the sizes of the files it makes too, which the page
 * checks its downloads against, since PGlite answers one of the wrong size with an error that says
 * nothing.
 *
 * DEMO_BASE is the path the site is served under. GitHub Pages serves a
 * project site from /<repository>/. Left unset, the base is /, which is
 * what local development uses.
 *
 * The explainer at about/ is a second page, so it is listed as an input
 * beside the demo's own, or the build would leave it out. Its entry only
 * starts the visit counter and attaches the footer's theme switch, so the
 * explainer never loads the demo's database client. The not-found page,
 * 404.html, is a third. GitHub Pages serves it for an address that has none,
 * and its entry attaches the switch alone, so the switch is built into a
 * file of its own and that page never loads the counter.
 *
 * A bundler warning fails the build, as build-logs.ts explains. Vite's
 * notice that a chunk is large is printed by Vite itself, never reaches that
 * check, and cannot fail anything. PGlite's client puts the main chunk past
 * Vite's default limit, so the notice would print on every build and teach
 * a reader to skip the output. The limit, in minified kB, sits above the
 * chunk as it is, and the Lighthouse audit in CI holds the page's script to
 * 250 KB gzipped.
 *
 * A visitor's own query runs in a worker, built as a module with a PGlite of its own, which loads on
 * the first run and never with the page. A worker's build has its own log, so the same check on
 * warnings is given to it.
 *
 * The design kit's plugin puts its pre-paint theme script into each page, and page-policy.ts
 * names it in the page's policy by the hash the kit gives for it. The build aims at the kit's
 * browser floor, for the script and the sheets alike, so the minifier leaves each light-dark() in
 * the kit's colors and the demo's palette as it is, which picks by the scheme of the element that
 * draws it. A lower target would rewrite each into switches set on the root.
 */
export default defineConfig({
    base: process.env.DEMO_BASE ?? '/',
    plugins: [react(), themeScriptPlugin(), pagePolicy(), themeSwitch(), savedCopy()],
    server: { fs: { allow: ['..'] } },
    optimizeDeps: { exclude: ['@electric-sql/pglite'] },
    build: {
        target: browserFloor(),
        chunkSizeWarningLimit: 1024,
        rolldownOptions: {
            onLog: failOnWarning,
            input: {
                main: fileURLToPath(new URL('./index.html', import.meta.url)),
                about: fileURLToPath(new URL('./about/index.html', import.meta.url)),
                notFound: fileURLToPath(new URL('./404.html', import.meta.url)),
            },
        },
    },
    worker: { format: 'es', rolldownOptions: { onLog: failOnWarning } },
    test: { environment: 'node', include: ['src/**/*.test.ts'] },
});
