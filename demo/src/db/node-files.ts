import { readFile } from 'node:fs/promises';

import { noInitdb, type Start } from './files.js';

/**
 * What the page downloads, read from disk for the unit tests, so they start Postgres from the same
 * two files saved-copy.ts makes for a visitor.
 */
export const readDatabaseFiles = async (): Promise<Start> => {
    const generated = async (name: string) =>
        new Blob([await readFile(new URL(`./generated/${name}`, import.meta.url))]);
    const wasm = await readFile(new URL(import.meta.resolve('@electric-sql/pglite/pglite.wasm')));
    const [pgliteWasmModule, initdbWasmModule, fsBundle, saved] = await Promise.all([
        WebAssembly.compile(wasm),
        noInitdb(),
        generated('postgres.data'),
        generated('store.data'),
    ]);
    return { files: { pgliteWasmModule, initdbWasmModule, fsBundle }, saved };
};
