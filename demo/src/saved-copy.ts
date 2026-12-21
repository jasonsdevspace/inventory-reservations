import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

import { PGlite } from '@electric-sql/pglite';
import type { Plugin } from 'vite';

/*
 * Makes the two files the page starts Postgres from, for the dev server, the build and the unit
 * tests alike. Setting Postgres up from nothing takes a slow device several seconds, so the page
 * opens a database saved here with the service's own schema and roles in place, and only adds the
 * demo's data to it.
 *
 * Both are made afresh each time from the installed PGlite and the two SQL files, and git ignores
 * them, since PGlite opens a copy another version saved without a word. They are made once as Vite
 * starts, so an edit to the SQL shows in the dev server only after it is started again.
 */

const GENERATED = new URL('./db/generated/', import.meta.url);
const MIGRATION = new URL('../../src/postgres/migrate/', import.meta.url);

/**
 * What the page never uses in PGlite's own data file: the script a blank database is set up from,
 * the files extensions are built with, and the libraries that convert between UTF-8 and another
 * encoding.
 *
 * LATIN1's library stays, since it works. A query that needed one of the others froze Postgres in a
 * browser before they were taken out, and now gets an error. Should PGlite fix that freeze, taking
 * them out starts to cost a visitor something, and is worth weighing again.
 */
const UNUSED = [/\/postgres\.bki$/, /\/pgxs\//, /\/utf8_and_(?!iso8859_1\.)\w+\.so$/];

/**
 * The most the page's database files may come to, gzipped. The room left is less than the smallest
 * of the three parts above gives back, so a part that is no longer found fails here. Node's gzip
 * packs them a little less tightly than GitHub Pages does, so a visitor downloads slightly less.
 */
const MOST_BYTES = 5_360_000;

/** Starts a database from nothing, small, and applies the service's schema and roles to it. */
const createDatabase = async () => {
    const db = await PGlite.create({
        initDbStartParams: ['--wal-segsize=1', '--set', 'wal_recycle=off'],
    });
    const migrate = async (name: string) =>
        db.exec(await readFile(new URL(name, MIGRATION), 'utf8'));
    await migrate('schema.sql');
    // roles.sql reads the service role's password from a setting, as the migration supplies it. Its
    // hash ships in a public file, so it is made from these words, which are no secret, and never
    // from the environment. Nothing in the page logs in.
    await db.query("select set_config('app.new_password', 'not-used-in-the-browser', false)");
    await migrate('roles.sql');
    return db;
};

/** The database as one archive, without its templates or the log of how it was made. */
const save = async (db: PGlite) => {
    // One at a time, since a database cannot be dropped inside the transaction a longer string is.
    for (const statement of [
        "update pg_database set datistemplate = false where datname in ('template0', 'template1')",
        'drop database template0',
        'drop database template1',
        'select pg_switch_wal()',
        'checkpoint',
    ]) {
        await db.exec(statement);
    }
    return Buffer.from(await (await db.dumpDataDir('none')).arrayBuffer());
};

/** What is read here of the file system PGlite runs on, whose own types it does not ship. */
interface DatabaseFolder {
    readonly readdir: (path: string) => string[];
    readonly stat: (path: string) => { readonly mode: number };
    readonly isDir: (mode: number) => boolean;
    readonly readFile: (path: string) => Uint8Array;
}

/**
 * PGlite's data file with the unused parts filled with zeros, which compress to almost nothing.
 * PGlite refuses the file at any other size, so they are filled and not removed. The data file is
 * many files end to end with no names between them, so each part is read from the running database
 * by its path, then found in the data file by its contents.
 */
const blankUnused = (data: Buffer, db: PGlite) => {
    const FS = db.Module.FS as DatabaseFolder;
    const blanked = Buffer.from(data);
    const visit = (folder: string) => {
        for (const name of FS.readdir(folder)) {
            const path = `${folder}/${name}`;
            if (name === '.' || name === '..' || path === '/pglite/data') continue;
            if (FS.isDir(FS.stat(path).mode)) visit(path);
            else if (UNUSED.some((unused) => unused.test(path))) {
                const content = FS.readFile(path);
                const start = data.indexOf(content);
                if (start !== -1) blanked.fill(0, start, start + content.length);
            }
        }
    };
    visit('/pglite');
    return blanked;
};

const gzipped = async (files: readonly Buffer[]) => {
    const sizes = await Promise.all(
        files.map(async (file) => (await promisify(gzip)(file)).length)
    );
    return sizes.reduce((sum, size) => sum + size, 0);
};

/** Makes both files, and gives their sizes, which the page checks its downloads against. */
const makeFiles = async () => {
    const installed = (name: string) =>
        readFile(fileURLToPath(import.meta.resolve(`@electric-sql/pglite/${name}`)));
    const [wasm, data, db] = await Promise.all([
        installed('pglite.wasm'),
        installed('pglite.data'),
        createDatabase(),
    ]);
    const postgres = blankUnused(data, db);
    const store = await save(db);
    await db.close();

    const bytes = await gzipped([wasm, postgres, store]);
    if (bytes > MOST_BYTES) {
        throw new Error(
            `the demo's database files come to ${String(bytes)} bytes gzipped, over their budget of ${String(MOST_BYTES)}. PGlite may have grown, or saved-copy.ts may no longer find a part it takes out`
        );
    }
    await mkdir(GENERATED, { recursive: true });
    await writeFile(new URL('postgres.data', GENERATED), postgres);
    await writeFile(new URL('store.data', GENERATED), store);
    return { POSTGRES_DATA_BYTES: postgres.length, STORE_DATA_BYTES: store.length };
};

export const savedCopy = (): Plugin => ({
    name: 'inventory-saved-copy',
    // A preview serves a build that is already made.
    config: async (_, { isPreview }) => (isPreview ? undefined : { define: await makeFiles() }),
});
