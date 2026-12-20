import initdbWasmUrl from '@electric-sql/pglite/initdb.wasm?url';
import fsBundleUrl from '@electric-sql/pglite/pglite.data?url';
import pgliteWasmUrl from '@electric-sql/pglite/pglite.wasm?url';

/** The size of the data file this build ships, which vite.config.ts writes in. */
declare const PGLITE_DATA_BYTES: number;

/** The files PGlite runs from, in the shape its own options take them. */
export interface DatabaseFiles {
    readonly pgliteWasmModule: WebAssembly.Module;
    readonly initdbWasmModule: WebAssembly.Module;
    readonly fsBundle: Blob;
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

/**
 * Downloads what Postgres runs from, before PGlite is asked to start.
 *
 * Left to itself, PGlite downloads these too, but it compiles its WebAssembly in a promise nothing
 * waits on, so a file that fails there never fails its start, and the page would wait for good.
 * Handed to it, they are downloaded once, here, where a failure reaches the caller. There is no
 * time limit, since a slow download still arrives.
 */
export const downloadDatabaseFiles = async (): Promise<DatabaseFiles> => {
    const compile = (response: Response) => WebAssembly.compileStreaming(response);
    const [pgliteWasmModule, initdbWasmModule, fsBundle] = await Promise.all([
        download(pgliteWasmUrl, compile),
        download(initdbWasmUrl, compile),
        download(fsBundleUrl, (response) => response.blob()),
    ]);
    if (fsBundle.size !== PGLITE_DATA_BYTES) {
        throw damaged(`${String(fsBundle.size)} bytes of ${String(PGLITE_DATA_BYTES)}`);
    }
    return { pgliteWasmModule, initdbWasmModule, fsBundle };
};
