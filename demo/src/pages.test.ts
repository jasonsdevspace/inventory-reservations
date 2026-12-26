import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { build } from 'vite';
import { describe, expect, it } from 'vitest';

const demo = new URL('..', import.meta.url);

/** An entry's script with everything it imports in it, joined into one text to search. */
const bundled = async (entry: string): Promise<string> => {
    const built = await build({
        configFile: false,
        logLevel: 'silent',
        build: {
            write: false,
            rolldownOptions: { input: fileURLToPath(new URL(entry, demo)) },
        },
    });
    if (!('output' in built)) throw new Error(`expected one build of ${entry}`);
    return built.output.map((file) => (file.type === 'chunk' ? file.code : '')).join('\n');
};

describe('the demo\u2019s pages', () => {
    it('each count visits from their own entry, a page added later included', async () => {
        // Every page the build serves but the not-found page is an index.html the demo keeps in
        // git, and each names its entry. Asked of git, so a page not yet added counts, and a report
        // or a build that writes one of its own is left out.
        const pages = execFileSync(
            'git',
            ['ls-files', '--cached', '--others', '--exclude-standard', '*index.html'],
            {
                cwd: demo,
                encoding: 'utf8',
            }
        )
            .split('\n')
            .filter((path) => path.length > 0);
        expect(pages.length).toBeGreaterThan(1);
        for (const page of pages) {
            const html = await readFile(new URL(page, demo), 'utf8');
            const entry = /<script type="module" src="\/(src\/[^"]+)"/.exec(html)?.[1];
            expect(entry, page).toBeDefined();
            const source = await readFile(new URL(entry ?? '', demo), 'utf8');
            // A call of its own, at the top of the entry, rather than a mention in a comment.
            expect(source, page).toMatch(/^startAnalytics\(\);$/m);
        }
    });

    it('leave the not-found page uncounted, since its address could hold anything', async () => {
        const html = await readFile(new URL('404.html', demo), 'utf8');
        const entries = [...html.matchAll(/<script type="module" src="\/([^"]+)"/g)];
        expect(entries.map(([, entry]) => entry)).toEqual(['src/not-found.ts']);
        expect(await bundled('src/not-found.ts')).not.toContain('plausible.io');
        // The explainer's script holds the address the counter sends to, so the check can find it.
        expect(await bundled('src/about.ts')).toContain('plausible.io');
    });
});
