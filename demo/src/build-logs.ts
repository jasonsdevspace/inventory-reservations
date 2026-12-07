import type { Rolldown } from 'vite';

/*
 * Any warning from Rolldown, the bundler Vite runs, fails the build, so a
 * new one is read rather than scrolled past.
 *
 * Two warnings from PGlite are let through. Both come from code PGlite runs
 * only under Node: a direct eval, and an import of node:module, which Vite
 * swaps for an empty module in a browser build. Each is matched on the
 * PGlite file the warning names, so the same warning about the demo's own
 * code still fails.
 *
 * The design kit's React modules open with a "use client" directive, which marks them for apps
 * built with React server components, and Rolldown warns that bundling may not keep it. A Vite
 * build has no server components, so dropping it changes nothing. That warning is let through
 * only for that directive in the kit's own files, so another directive, or the same one in
 * another package or the demo's own code, still fails.
 *
 * The codes Vite already decides on go to its own handler. It fails the
 * build on UNRESOLVED_IMPORT and hides CIRCULAR_DEPENDENCY and
 * THIS_IS_UNDEFINED.
 */
const PGLITE = '/node_modules/@electric-sql/pglite/';
const EXTERNALIZED_FOR_PGLITE = new RegExp(
    `^Module "node:module" has been externalized for browser compatibility, imported by "[^"]*${PGLITE}`
);
const VITES_OWN = new Set(['UNRESOLVED_IMPORT', 'CIRCULAR_DEPENDENCY', 'THIS_IS_UNDEFINED']);

// A file in the kit's own dist folder, with no package nested under it.
const KIT_FILE = /\/node_modules\/@jasonsdevspace\/design-kit\/dist\/(?:(?!node_modules\/)[^"])*$/;
const USE_CLIENT_IN_KIT =
    /module level directive "use client" in "(?:[^"]*\/)?node_modules\/@jasonsdevspace\/design-kit\/dist\/(?:(?!node_modules\/)[^"])*"/;

const fromPglite = (log: Rolldown.RolldownLog): boolean =>
    (log.code === 'EVAL' && (log.id?.includes(PGLITE) ?? false)) ||
    (log.plugin === 'rolldown:vite-resolve' && EXTERNALIZED_FOR_PGLITE.test(log.message));

const fromKit = (log: Rolldown.RolldownLog): boolean =>
    log.code === 'MODULE_LEVEL_DIRECTIVE' &&
    KIT_FILE.test(log.id ?? '') &&
    USE_CLIENT_IN_KIT.test(log.message);

// Rolldown's own messages open with their code, so the code is added only when one does not.
const described = (log: Rolldown.RolldownLog): string =>
    [
        log.plugin && `[plugin ${log.plugin}]`,
        log.code && !log.message.includes(`[${log.code}]`) && `[${log.code}]`,
        log.id,
        log.message,
    ]
        .filter(Boolean)
        .join(' ');

/** Fails the build on any warning that is not PGlite's, the kit's directive, or one Vite handles. */
export const failOnWarning: NonNullable<Rolldown.InputOptions['onLog']> = (level, log, handler) => {
    if (level !== 'warn' || (log.code !== undefined && VITES_OWN.has(log.code))) {
        handler(level, log);
        return;
    }
    if (fromPglite(log)) return;
    if (fromKit(log)) return;
    throw new Error(`the build warned: ${described(log)}`);
};
