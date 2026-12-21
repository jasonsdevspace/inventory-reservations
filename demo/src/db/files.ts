import pgliteWasmUrl from '@electric-sql/pglite/pglite.wasm?url';

import postgresUrl from './generated/postgres.data?url';
import storeUrl from './generated/store.data?url';

/** The sizes of the two files saved-copy.ts makes, which it writes in. */
declare const POSTGRES_DATA_BYTES: number;
declare const STORE_DATA_BYTES: number;

/** The files PGlite runs from, in the shape its own options take them. */
export interface DatabaseFiles {
    readonly pgliteWasmModule: WebAssembly.Module;
    readonly initdbWasmModule: WebAssembly.Module;
    readonly fsBundle: Blob;
}

/**
 * What the page starts from. The saved database is apart from the files, which are kept for the
 * visit and sent to each worker, since nothing needs it once the store is open.
 */
export interface Start {
    readonly files: DatabaseFiles;
    readonly saved: Blob;
}

const lost = (cause: unknown) =>
    new Error('a file it needs did not arrive. Check your connection, then reload the page', {
        cause,
    });
const damaged = (cause: unknown) =>
    new Error('a file it needs arrived damaged. Reload the page to try again', { cause });

/** A file as whatever `read` makes of it, or an error that says in words what went wrong. */
const download = async <T>(url: string, read: (response: Response) => Promise<T>): Promise<T> => {
    const response = await fetch(url).catch((error: unknown) => {
        throw lost(error);
    });
    if (!response.ok) {
        throw new Error(
            response.status === 404
                ? "a file it needs is missing from the site. Reload the page, and if that doesn't help, try again later"
                : `the site answered with error ${String(response.status)} for a file it needs. Wait a minute, then reload the page`
        );
    }
    try {
        return await read(response);
    } catch (error) {
        // A connection that drops partway fails the read as a TypeError. Anything else, such as a
        // browser with no WebAssembly, says what it is.
        if (error instanceof TypeError) throw lost(error);
        throw error instanceof WebAssembly.CompileError ? damaged(error) : error;
    }
};

/** A file's bytes, once every one has arrived. */
const whole = (bytes: number) => async (response: Response) => {
    const blob = await response.blob();
    if (blob.size !== bytes) throw damaged(`${String(blob.size)} bytes of ${String(bytes)}`);
    return blob;
};

/**
 * A WebAssembly module with nothing in it, in place of initdb, the program that sets up a blank
 * database. A saved one never runs it, and PGlite downloads the real one unless it is handed a
 * module.
 */
export const noInitdb = () =>
    WebAssembly.compile(new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00]));

/**
 * Downloads what Postgres runs from and the database it opens, before PGlite is asked to start.
 *
 * Left to itself, PGlite downloads its own files too, but it compiles its WebAssembly in a promise
 * nothing waits on, so a file that fails there never fails its start, and the page would wait for
 * good. Handed to it, they are downloaded once, here, where a failure reaches the caller. There is
 * no time limit, since a slow download still arrives.
 */
export const downloadDatabaseFiles = async (): Promise<Start> => {
    const [pgliteWasmModule, initdbWasmModule, fsBundle, saved] = await Promise.all([
        download(pgliteWasmUrl, (response) => WebAssembly.compileStreaming(response)),
        noInitdb(),
        download(postgresUrl, whole(POSTGRES_DATA_BYTES)),
        download(storeUrl, whole(STORE_DATA_BYTES)),
    ]);
    return { files: { pgliteWasmModule, initdbWasmModule, fsBundle }, saved };
};
