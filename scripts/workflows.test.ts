// @vitest-environment node
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { repositoryFiles } from './repository.mjs';

/*
 * What the workflows promise that only reading them can hold: a browser installed without the
 * system packages the runner already has, within a time of its own.
 */

const workflows = repositoryFiles(import.meta.url, (path) =>
    /^\.github\/workflows\/[^/]+\.ya?ml$/.test(path)
);

/**
 * A workflow's text without its comments or Windows line ends. A comment after a value is dropped
 * as well as a line of one, so a step that mentions a flag in a comment is not taken for using it.
 */
const withoutComments = (text: string) =>
    `${text}\n`
        .replace(/\r\n/g, '\n')
        .replace(/^[ \t]*#.*\n/gm, '')
        .replace(/[ \t]+#[ \t].*$/gm, '');

/** One step of a workflow: how far its dash is indented, and its lines. */
interface Step {
    readonly indent: string;
    readonly text: string;
}

/**
 * A workflow's steps, each with its lines, read without comments or Windows line ends. A comment
 * after a value is dropped as well as a line of one, so a step that mentions a flag in a comment
 * is not taken for using it.
 */
const stepsOf = (text: string): Step[] =>
    [...withoutComments(text).matchAll(/^( *)- .*\n(?:\1 {2}.*\n|[ \t]*\n)*/gm)].map(
        ([step = '', indent = '']) => ({ indent, text: step })
    );

/** Whether a step installs a browser, by the Playwright package or command it runs. */
const installsBrowser = ({ text }: Step) =>
    /(?:@playwright\/test|playwright(?:-core)?)(?:@\S+)?\s+install\b/.test(text);

/** Whether the step has a time limit of its own, as a key of the step and not of an input. */
const hasOwnTimeLimit = ({ indent, text }: Step) =>
    new RegExp(`^${indent} {2}timeout-minutes: ['"]?[1-5]['"]?\\s*$`, 'm').test(text);

/** A workflow's jobs, each by its id with the lines under it, read without comments. */
const jobsOf = (text: string) => {
    const lines = withoutComments(text);
    const start = lines.search(/^jobs:/m);
    if (start < 0) return [];
    return lines
        .slice(start)
        .split(/^ {4}(?=[A-Za-z_][\w-]*:\s*$)/m)
        .slice(1)
        .map((block) => ({
            id: block.slice(0, block.indexOf(':')),
            body: `\n${block.slice(block.indexOf('\n') + 1)}`,
        }));
};

/** A job's own name, as its check is reported. */
const nameOf = (body: string) => /^ {8}name: *(.+?) *$/m.exec(body)?.[1];

/** The condition a job runs under, when it has one of its own. */
const conditionOf = (body: string) => /^ {8}if: *(.+?) *$/m.exec(body)?.[1];

/** The jobs a job needs, written as one name, a list on a line or a list below. */
const needsOf = (body: string): string[] => {
    const own = /^ {8}needs:(.*)\n((?: {12}- .*\n)*)/m.exec(body);
    return `${own?.[1] ?? ''} ${own?.[2] ?? ''}`.match(/[A-Za-z_][\w-]*/g) ?? [];
};

/** A job's first step, read from its `steps:` on, so a list above them is not taken for one. */
const firstStepOf = (body: string) =>
    stepsOf(body.slice(Math.max(0, body.search(/^ {8}steps:/m))))[0]?.text ?? '';

/**
 * Whether a job builds the demo: a build command in a step that runs in demo/, by its own folder or
 * the job's, or that names the folder. The service's own build runs at the top and is not one.
 */
const buildsDemo = ({ body }: { body: string }) =>
    stepsOf(body).some(({ text }) => {
        if (/\bvite build\b/.test(text)) return true;
        const folder =
            /^\s+working-directory: *(\S+)/m.exec(text)?.[1] ??
            /^ {16}working-directory: *(\S+)/m.exec(body)?.[1];
        const command = /\bnpm\b.*\brun\b.*\bbuild\b.*/.exec(text)?.[0];
        return command !== undefined && (folder === 'demo' || /\bdemo\b/.test(text));
    });

/**
 * The actions from outside GitHub, other than those `allowed`, that run in a job of a workflow which
 * can write: one that grants itself any write or write-all, or one with no permissions of its own
 * under a workflow that grants a write. A local action is the repository's own. An action is named
 * by its owner and repository, whatever path follows, and a container action by its whole name.
 */
const outsideActionsWhereWritable = (text: string, allowed: ReadonlySet<string>) => {
    const plain = withoutComments(text);
    const above = plain.slice(0, Math.max(0, plain.search(/^jobs:/m)));
    const writes = (permissions: string) => /:\s*write\b|write-all/.test(permissions);
    return jobsOf(text)
        .filter(({ body }) => (/^ {8}permissions:/m.test(body) ? writes(body) : writes(above)))
        .flatMap(({ id, body }) =>
            [...body.matchAll(/^\s*-?\s*uses:\s*['"]?([^\s'"#]+)/gm)]
                .map((match) => match[1] ?? '')
                .filter((ref) => !ref.startsWith('./'))
                .map((ref) =>
                    ref.startsWith('docker://')
                        ? ref
                        : (ref.split('@')[0]?.split('/').slice(0, 2).join('/') ?? ref)
                )
                .filter((action) => !action.startsWith('actions/') && !allowed.has(action))
                .map((action) => `${id} ${action}`)
        );
};

describe('the workflows', () => {
    const steps = [...workflows.values()].flatMap(stepsOf);

    it('grant only read access to the repository by default, in every workflow', () => {
        expect(
            [...workflows]
                .filter(
                    ([, text]) => !/^permissions:\n {4}contents: read\n(?! {4}[\w-]+:)/m.test(text)
                )
                .map(([path]) => path)
        ).toEqual([]);
    });

    it('pin every action to a full commit, in every workflow', () => {
        const unpinned = [...workflows].flatMap(([path, text]) =>
            [...text.matchAll(/^\s+(?:- )?uses: (\S+)/gm)]
                .map((match) => match[1] ?? '')
                .filter((use) => !use.startsWith('./') && !/@[0-9a-f]{40}$/.test(use))
                .map((use) => `${path} ${use}`)
        );
        expect(unpinned).toEqual([]);
        for (const path of ['.github/workflows/message.yml', '.github/workflows/release.yml'])
            expect(workflows.get(path) ?? '', path).toMatch(/uses: \S+@[0-9a-f]{40}/);
    });

    it('check out without keeping the token in the repository, in every workflow', () => {
        const keeping = [...workflows].flatMap(([path, text]) =>
            stepsOf(text)
                .filter(({ text: step }) => /uses: actions\/checkout@/.test(step))
                .filter(({ text: step }) => !/^\s+persist-credentials: false$/m.test(step))
                .map(() => path)
        );
        expect(keeping).toEqual([]);
        expect(workflows.get('.github/workflows/ci.yml') ?? '').toMatch(/uses: actions\/checkout@/);
    });

    it('name each job for what it does, in plain words rather than its id, in every workflow', () => {
        const unnamed = [...workflows].flatMap(([path, text]) =>
            jobsOf(text)
                .map(({ id, body }) => ({
                    id,
                    name: nameOf(body) ?? '',
                }))
                .filter(({ id, name }) => name === '' || name === id || !/\s/.test(name))
                .map(({ id }) => `${path} ${id}`)
        );
        expect(jobsOf(workflows.get('.github/workflows/ci.yml') ?? '').length).toBeGreaterThan(0);
        expect(unnamed).toEqual([]);
    });

    it('install a browser without the system packages the runner already has', () => {
        // The packages come from Ubuntu's mirror, which has been slow enough to run a job out
        // of time before its tests began.
        expect(steps.filter(({ text }) => /--with-deps|\binstall-deps\b/.test(text))).toEqual([]);
    });

    it('give each browser install a time limit of its own', () => {
        const installs = steps.filter(installsBrowser);
        expect(installs.length).toBeGreaterThan(0);
        expect(installs.filter((step) => !hasOwnTimeLimit(step))).toEqual([]);
    });

    it('run every job on a named image, with a name and a time limit of its own', () => {
        const unready = [...workflows].flatMap(([path, text]) =>
            jobsOf(text)
                // A job that calls another workflow takes the image and the time limits of the
                // jobs in it, and keeps only its name.
                .filter(
                    ({ body }) =>
                        !/^ {8}name: \S/m.test(body) ||
                        (!/^ {8}uses:/m.test(body) &&
                            (!/^ {8}timeout-minutes: \d+\s*$/m.test(body) ||
                                !/^ {8}runs-on: ubuntu-26\.04\s*$/m.test(body)))
                )
                .map(({ id }) => `${path} ${id}`)
        );
        expect([...workflows.keys()].length).toBeGreaterThan(0);
        expect(unready).toEqual([]);
    });

    it("run no action but GitHub's own in a release job that can write", () => {
        const release = workflows.get('.github/workflows/release.yml') ?? '';
        expect(jobsOf(release).length).toBeGreaterThan(0);
        expect(outsideActionsWhereWritable(release, new Set())).toEqual([]);
    });

    it('run no third-party action in a CI or deploy job that can write, but the build actions a push needs', () => {
        // Docker's own actions to set up the builder, sign in and build, which pushing the image
        // takes. Any other action from outside GitHub runs where nothing can be written.
        for (const path of ['.github/workflows/ci.yml', '.github/workflows/deploy.yml']) {
            const text = workflows.get(path) ?? '';
            expect(jobsOf(text).length, path).toBeGreaterThan(0);
            expect(
                outsideActionsWhereWritable(
                    text,
                    new Set([
                        'docker/setup-buildx-action',
                        'docker/login-action',
                        'docker/build-push-action',
                    ])
                ),
                path
            ).toEqual([]);
        }
    });

    it('find every action and every writing job, however they are written', () => {
        const workflow = [
            'permissions:',
            '    contents: read',
            'jobs:',
            '    a:',
            '        permissions: write-all',
            '        steps:',
            "            - uses: 'github/codeql-action/upload-sarif@abc'",
            '    b:',
            '        permissions:',
            '            attestations: write',
            '        steps:',
            '            - uses: docker://aquasec/trivy:latest',
            '    c:',
            '        steps:',
            '            - uses: some/action@abc',
            '    d:',
            '        permissions:',
            '            packages: write',
            '        steps:',
            '            - uses: actions/checkout@abc',
            '            - uses: ./.github/actions/local',
            '            - uses: docker/login-action@abc',
        ].join('\n');
        expect(outsideActionsWhereWritable(workflow, new Set(['docker/login-action']))).toEqual([
            'a github/codeql-action',
            'b docker://aquasec/trivy:latest',
        ]);
        expect(
            outsideActionsWhereWritable(
                workflow.replace('    contents: read', '    contents: write'),
                new Set(['docker/login-action'])
            )
        ).toContain('c some/action');
    });

    it('run the tests against the database docker-compose.yml defines, its image pinned there alone', () => {
        const compose = readFileSync(new URL('../docker-compose.yml', import.meta.url), 'utf8');
        // The service CI starts, from its name to the next service at the same depth.
        const postgres = /^ {4}postgres:\n(?:(?: {5,}.*)?\n)*/m.exec(compose)?.[0] ?? '';
        expect(postgres).toMatch(/^ {8}image: postgres:\S+@sha256:[0-9a-f]{64}\s*$/m);
        // CI starts compose's own database, so an update Dependabot makes there is the one CI
        // runs, and no second copy of the image, in a service container or anywhere else, can
        // fall behind it.
        for (const [path, text] of workflows) {
            expect(text, path).not.toMatch(/^\s*services:/m);
            expect(text, path).not.toMatch(/\bpostgres:\d/);
        }
        expect(workflows.get('.github/workflows/ci.yml')).toMatch(
            /^\s*run: docker compose up --detach --wait postgres\s*$/m
        );
    });

    it('read a step the way GitHub does, whatever the step looks like', () => {
        const [step] = stepsOf(
            [
                '            - run: npx @playwright/test install chromium # not --with-deps',
                '              with:',
                '                  timeout-minutes: 3',
            ].join('\n')
        );
        if (!step) throw new Error('expected a step');
        expect(installsBrowser(step)).toBe(true);
        expect(step.text).not.toMatch(/--with-deps/);
        // A list above a job's steps, such as its needs, is not a step.
        const [listed] = jobsOf(
            [
                'jobs:',
                '    a:',
                '        needs:',
                '            - b',
                '            - c',
                '        steps:',
                '            - run: echo first',
            ].join('\n')
        );
        expect(needsOf(listed?.body ?? '')).toEqual(['b', 'c']);
        expect(firstStepOf(listed?.body ?? '').trim()).toBe('- run: echo first');
        // A time limit given to an action's input is not the step's own.
        expect(hasOwnTimeLimit(step)).toBe(false);
        const [quoted] = stepsOf("    - run: npx playwright install\n      timeout-minutes: '3'");
        if (!quoted) throw new Error('expected a step');
        expect(hasOwnTimeLimit(quoted)).toBe(true);
    });
});

/** How far a line is indented. */
const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Where a step key sits: its indent, and two more past a dash that opens the step. */
const keyIndentOf = (line: string): number => indentOf(line) + (/^\s*- /.test(line) ? 2 : 0);

/** The lines after `start` that sit deeper than `base`, blank lines among them. */
const linesUnder = (lines: readonly string[], start: number, base: number): string[] => {
    const body: string[] = [];
    for (const line of lines.slice(start + 1)) {
        if (line.trim() !== '' && indentOf(line) <= base) break;
        body.push(line);
    }
    return body;
};

/**
 * Every `run:` value in a workflow, and every `script:` input, which an `actions/github-script`
 * step runs, so a test can read what reaches a shell or a script and nothing else. A block's lines,
 * and a plain or quoted value's continuation lines, sit deeper than its key, and the key of a
 * `- run:` step sits two places past the dash.
 */
const runsIn = (text: string): string[] => {
    const lines = text.split('\n');
    return lines.flatMap((line, at) => {
        const value = /^\s*(?:- )?(?:run|script):\s*(.*)$/.exec(line)?.[1];
        if (value === undefined) return [];
        const first = /^[|>][-+0-9]*\s*$/.test(value) ? '' : value;
        return [[first, ...linesUnder(lines, at, keyIndentOf(line))].join('\n').trim()];
    });
};

/** A workflow's text without its comment lines, so a word in a comment is not taken for a key. */
const uncommented = (text: string): string => text.replace(/^\s*#.*$/gm, '');

describe('the image and its release', () => {
    const ci = workflows.get('.github/workflows/ci.yml') ?? '';
    const deploy = workflows.get('.github/workflows/deploy.yml') ?? '';
    const release = workflows.get('.github/workflows/release.yml') ?? '';

    /** The lines of a block of permissions, one grant each, as `name: access`. */
    const linesOf = (block: string) =>
        block
            .split('\n')
            .map((line) => line.trim().replace(/\s*:\s*['"]?([\w-]+)['"]?$/, ': $1'))
            .filter(Boolean);

    /**
     * What a job is granted: its own permissions, as a block, a map on one line or `write-all`, or
     * where it sets none, the workflow's own.
     */
    const grantsOf = (text: string, body: string) => {
        const own = /^ {8}permissions:[ \t]*(.*)\n((?: {12}.*\n)*)/m.exec(body);
        if (!own) {
            const plain = withoutComments(text);
            const top = /^permissions:[ \t]*(.*)\n((?: {4}.*\n)*)/m.exec(plain);
            if (!top) return [];
            return top[1]?.trim() ? [top[1].trim()] : linesOf(top[2] ?? '');
        }
        const inline = own[1]?.trim() ?? '';
        if (inline.startsWith('{')) return linesOf(inline.slice(1, -1).replace(/,/g, '\n'));
        return inline ? [inline] : linesOf(own[2] ?? '');
    };

    /** The jobs of a workflow granted `grant`, write-all among them. */
    const holding = (text: string, grant: string) =>
        jobsOf(text)
            .filter(({ body }) => {
                const grants = grantsOf(text, body);
                return grants.includes(grant) || grants.includes('write-all');
            })
            .map(({ id }) => id);

    it('reads a grant however a job writes its permissions, or takes them from the workflow', () => {
        const workflow = (job: string) =>
            ['permissions:', '    contents: read', 'jobs:', '    a:', job].join('\n');
        expect(holding(workflow('        permissions: write-all'), 'packages: write')).toEqual([
            'a',
        ]);
        expect(
            holding(
                workflow("        permissions: { contents: 'write', packages: read }"),
                'contents: write'
            )
        ).toEqual(['a']);
        expect(holding(workflow('        steps: []'), 'contents: read')).toEqual(['a']);
        expect(
            holding(
                workflow('        permissions:\n            packages: "write"'),
                'packages: write'
            )
        ).toEqual(['a']);
    });

    it('signs a provenance of the image CI pushes, by its digest, in a job that runs only GitHub actions', () => {
        const attest = jobsOf(deploy).find(({ id }) => id === 'attest')?.body ?? '';
        expect(attest).toMatch(/^ {8}needs: checks\s*$/m);
        expect(attest).toMatch(/^ {8}if: needs\.checks\.outputs\.image-pushed == 'true'\s*$/m);
        // The checks hand on the image job's own outputs.
        expect(ci).toMatch(/^ {16}value: \$\{\{ jobs\.image\.outputs\.name \}\}\s*$/m);
        expect(ci).toMatch(/^ {16}value: \$\{\{ jobs\.image\.outputs\.digest \}\}\s*$/m);
        expect(ci).toMatch(/^ {16}value: \$\{\{ jobs\.image\.outputs\.pushes \}\}\s*$/m);
        const step = stepsOf(attest).find(({ text }) =>
            /uses: actions\/attest@[0-9a-f]{40}\b/.test(text)
        )?.text;
        expect(step).toMatch(
            /^\s+subject-name: \$\{\{ needs\.checks\.outputs\.image-name \}\}\s*$/m
        );
        expect(step).toMatch(
            /^\s+subject-digest: \$\{\{ needs\.checks\.outputs\.image-digest \}\}\s*$/m
        );
        expect(step).toMatch(/^\s+push-to-registry: true\s*$/m);
        // A storage record is kept only for a repository an organization owns.
        expect(step).toMatch(/^\s+create-storage-record: false\s*$/m);
        expect(
            [...attest.matchAll(/^\s*-?\s*uses:\s*['"]?([^\s'"#]+)/gm)]
                .map((match) => match[1] ?? '')
                .filter((ref) => !ref.startsWith('actions/'))
        ).toEqual([]);
        expect(holding(deploy, 'attestations: write')).toEqual(['attest']);
        expect(holding(deploy, 'id-token: write').filter((id) => id !== 'deploy')).toEqual([
            'attest',
        ]);
        expect(holding(ci, 'attestations: write')).toEqual([]);
        expect(holding(ci, 'id-token: write')).toEqual([]);
        expect(holding(release, 'attestations: write')).toEqual([]);
        expect(holding(release, 'id-token: write')).toEqual([]);
        // No image is tagged as passing without its signed provenance.
        expect(jobsOf(deploy).find(({ id }) => id === 'publish')?.body ?? '').toMatch(
            /^ {8}needs: \[[^\]]*\battest\b[^\]]*\]\s*$/m
        );
    });

    it('tags the image and writes the release on GitHub in jobs of their own, neither holding both writes', () => {
        expect(holding(release, 'packages: write')).toEqual(['tag']);
        expect(holding(release, 'contents: write')).toEqual(['release']);
        const tag = jobsOf(release).find(({ id }) => id === 'tag')?.body ?? '';
        const github = jobsOf(release).find(({ id }) => id === 'release')?.body ?? '';
        expect(grantsOf(release, tag)).toEqual(['contents: read', 'packages: write']);
        expect(grantsOf(release, github)).toEqual(['contents: write']);
        expect(tag).toMatch(
            /docker buildx imagetools create --tag "\$IMAGE:\$VERSION" "\$IMAGE@\$DIGEST"/
        );
        // A run started again writes the artifact afresh.
        expect(tag).toMatch(/^\s+overwrite: true\s*$/m);
        expect(github).toMatch(/^ {8}needs: \[agree, tag\]\s*$/m);
        expect(github).toMatch(/gh release create "\$TAG"/);
        expect(github).not.toMatch(/docker|packages/);
    });
});

describe('the message workflow', () => {
    const message = workflows.get('.github/workflows/message.yml') ?? '';

    it('calls the shared check pinned to a commit, with the version it was tagged beside it', () => {
        expect(message).toMatch(
            /^ {8}uses: jasonsdevspace\/tooling\/\.github\/workflows\/pr-message\.yml@[0-9a-f]{40} # pr-message\/v\d+\.\d+\.\d+\s*$/m
        );
        expect(message).not.toMatch(/^ {8}steps:/m);
    });

    it('hands the shared check no secret', () => {
        expect(uncommented(message)).not.toMatch(/\bsecrets\b/);
    });

    it('grants the shared check read access to the repository alone', () => {
        expect(message).toMatch(/^permissions:\n {4}contents: read\n(?! {4}[\w-]+:)/m);
        expect(message).not.toMatch(/^ {8}permissions:/m);
    });

    it('runs on pull requests alone, and again on an edit to the title or body', () => {
        expect(uncommented(message)).toMatch(
            /^on:\n {4}pull_request:\n {8}types: \[opened, edited, reopened, synchronize\]\n(?! {4}\w)/m
        );
    });
});

describe('what reaches a script', () => {
    /** ci.yml's text. */
    const ci = () => workflows.get('.github/workflows/ci.yml') ?? '';

    it('passes no pull request or event text into a script, only through env', () => {
        const pasted = [...workflows].flatMap(([path, text]) =>
            runsIn(uncommented(text))
                .filter((run) =>
                    /\$\{\{(?:(?!\}\})[\s\S])*?\bgithub\.(?:event\b|head_ref)/.test(run)
                )
                .map(() => path)
        );
        expect(pasted).toEqual([]);
        expect(runsIn(ci()).length).toBeGreaterThan(0);
    });

    it('runs on no trigger that hands a pull request a privileged token', () => {
        expect(
            [...workflows]
                .filter(([, text]) =>
                    /^on:.*\b(?:pull_request_target|workflow_run)\b|^\s+(?:- *)?(?:pull_request_target|workflow_run)\s*(?::|$)/m.test(
                        uncommented(text)
                    )
                )
                .map(([path]) => path)
        ).toEqual([]);
    });

    it('finds event text in a script however it is written, and a privileged trigger however it is named', () => {
        const pasted = (yaml: string) =>
            runsIn(yaml).some((run) =>
                /\$\{\{(?:(?!\}\})[\s\S])*?\bgithub\.(?:event\b|head_ref)/.test(run)
            );
        expect(pasted('      - run: echo "${{ github.event.pull_request.title }}"\n')).toBe(true);
        expect(pasted('      - run: |\n          printf %s "${{ toJSON(github.event) }}"\n')).toBe(
            true
        );
        expect(
            pasted('      - run: echo start &&\n          echo "${{ github.head_ref }}"\n')
        ).toBe(true);
        expect(
            pasted(
                "      - uses: actions/github-script@v8\n        with:\n          script: |\n            core.info('${{ format('{0}', github.event.issue.title) }}')\n"
            )
        ).toBe(true);
        expect(
            pasted(
                '      - run: echo "$TITLE"\n        env:\n          TITLE: ${{ github.event.pull_request.title }}\n'
            )
        ).toBe(false);
        for (const on of [
            'on: pull_request_target\n',
            'on: [push, workflow_run]\n',
            'on:\n    - pull_request_target\n',
            'on:\n    workflow_run:\n        workflows: [CI]\n',
        ])
            expect(
                /^on:.*\b(?:pull_request_target|workflow_run)\b|^\s+(?:- *)?(?:pull_request_target|workflow_run)\s*(?::|$)/m.test(
                    on
                ),
                on
            ).toBe(true);
    });
});

/** A head check's script, line by line, failing loudly on a step that has no `run: |` block. */
const headBlockOf = (step: string): string => {
    const at = step.indexOf('run: |');
    if (at < 0) throw new Error(`a head check with no run block: ${step.split('\n')[0] ?? ''}`);
    return step
        .slice(at + 'run: |'.length)
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line !== '')
        .join('\n');
};

describe("the demo's deploy and the image's publish", () => {
    const ci = workflows.get('.github/workflows/ci.yml') ?? '';
    const jobs = jobsOf(ci).map((job) => ({ ...job, name: nameOf(job.body) }));
    /** Whether a step keeps the demo's build for the jobs that read it, or fetches it. */
    const keepsBuild = (step: string) =>
        /uses: actions\/upload-artifact@/.test(step) && /^\s+name: demo-build\s*$/m.test(step);
    const fetchesBuild = (step: string) =>
        /uses: actions\/download-artifact@/.test(step) && /^\s+name: demo-build\s*$/m.test(step);
    /** Names in one order, so two lists can be compared whatever order each is written in. */
    const sorted = (names: readonly (string | undefined)[]) =>
        names.map((name) => name ?? '').sort((a, b) => a.localeCompare(b));
    /**
     * The job that builds the demo, the one that keeps its build for the deploy, every other job
     * that reads the build, which are the ones that test it, and the one that answers for them.
     */
    const builder = jobs.find(({ body }) => stepsOf(body).some(({ text }) => keepsBuild(text)));
    const PAGES = /uses: actions\/upload-pages-artifact@[0-9a-f]{40}\b/;
    const keepers = jobs.filter(({ body }) => PAGES.test(body));
    const readers = jobs.filter(
        ({ body }) => !PAGES.test(body) && stepsOf(body).some(({ text }) => fetchesBuild(text))
    );
    const last = jobs.find(({ name }) => name === 'Browser tests');
    const deployJobs = jobsOf(workflows.get('.github/workflows/deploy.yml') ?? '');
    /** A job of the deploy workflow, by its id. */
    const deployJob = (id: string) => deployJobs.find((job) => job.id === id)?.body ?? '';
    const HEAD_NEEDS = /^ {8}needs: checks\s*$/m;
    const DEPLOY_NEEDS = /^ {8}needs: \[checks, head\]\s*$/m;
    const DEPLOY_PERMISSIONS =
        /^ {8}permissions:\n {12}contents: read\n {12}pages: write\n {12}id-token: write\n(?! {12})/m;
    const DEPLOY_TRIGGERS = ['push', 'workflow_dispatch'];
    const DEPLOY_CHAIN: [string, RegExp][] = [
        ['deploy', DEPLOY_NEEDS],
        ['head', HEAD_NEEDS],
        ['attest', /^ {8}needs: checks\s*$/m],
        ['publish', /^ {8}needs: \[checks, attest\]\s*$/m],
    ];

    it('builds the demo in one job, and tests and deploys that one build', () => {
        const builders = [...workflows].flatMap(([path, text]) =>
            jobsOf(text)
                .filter(buildsDemo)
                .map(({ id }) => `${path} ${id}`)
        );
        expect(builders).toEqual([`.github/workflows/ci.yml ${builder?.id ?? ''}`]);
        const build = stepsOf(builder?.body ?? '').find(({ text }) => keepsBuild(text))?.text;
        expect(build).toMatch(/^\s+path: demo\/dist\s*$/m);
        expect(build).toMatch(/^\s+if-no-files-found: error\s*$/m);
        expect(build).toMatch(/^\s+retention-days: 7\s*$/m);
        // What is tested and what is kept for the deploy are both the one build.
        for (const { id, body } of [...readers, ...keepers])
            expect(stepsOf(body).find(({ text }) => fetchesBuild(text))?.text, id).toMatch(
                /^\s+path: demo\/dist\s*$/m
            );
    });

    it('keeps the build as the Pages artifact only once it has passed its tests, and deploys only that', () => {
        const deploy = deployJob('deploy');
        // The Pages deploy can look for an artifact its own job has only just finished before it
        // is listed, so the artifact is made in a job of its own, and the deploy job run again
        // alone finds the one it kept. The deploy refuses a run that holds two, so one step alone
        // makes it, once the build and every job that tests it have passed, and a run started again
        // after a failed test holds one.
        expect(stepsOf(ci).filter(({ text }) => PAGES.test(text)).length).toBe(1);
        const [pages] = keepers;
        expect(sorted(needsOf(pages?.body ?? ''))).toEqual(
            sorted([builder, ...readers].map((job) => job?.id))
        );
        // With no status function in it, the condition also waits for each of those to succeed.
        expect(conditionOf(pages?.body ?? '')).toBe(
            "github.ref == 'refs/heads/main' && github.event_name != 'pull_request'"
        );
        const keep = stepsOf(pages?.body ?? '').find(({ text }) => PAGES.test(text))?.text;
        expect(keep).toMatch(/^\s+path: demo\/dist\s*$/m);
        expect(keep).toMatch(/^\s+retention-days: 7\s*$/m);
        expect(keep).not.toMatch(/^\s+(?:- )?if:/m);
        // The checks the deploy needs are CI's, the demo's jobs among them.
        expect(deploy).toMatch(/^ {8}needs: \[checks, head\]\s*$/m);
        expect(deployJob('checks')).toMatch(/^ {8}uses: \.\/\.github\/workflows\/ci\.yml\s*$/m);
        expect(deploy).toMatch(/uses: actions\/deploy-pages@[0-9a-f]{40}\b/);
        expect(deploy).not.toMatch(
            /uses: actions\/(?:download-artifact|upload-artifact|upload-pages-artifact)@/
        );
        expect(ci).not.toMatch(/\bdemo-dist\b/);
    });

    it("runs every project of the demo's Playwright config, each in a half of its own", () => {
        const config = readFileSync(
            new URL('../demo/playwright.config.ts', import.meta.url),
            'utf8'
        );
        const projects = [
            ...(/^ {4}projects: \[\n([\s\S]*?)^ {4}\]/m.exec(config)?.[1] ?? '').matchAll(
                /\bname: '([^']+)'/g
            ),
        ].map((match) => match[1]);
        const halves = readers.find(({ body }) => /^ {8}strategy:/m.test(body))?.body ?? '';
        const matrix = [...halves.matchAll(/^ +(?:- )?project: (\S+)$/gm)].map((match) => match[1]);
        expect(projects.length).toBeGreaterThan(0);
        expect(sorted(matrix)).toEqual(sorted(projects));
        // Each half runs its own project, handed to the script through env.
        const run = stepsOf(halves).find(({ text }) => /\bnpm run e2e\b/.test(text))?.text;
        expect(run).toMatch(/^\s+PROJECT: \$\{\{ matrix\.project \}\}\s*$/m);
        expect(run).toMatch(/\bnpm run e2e -- --project="\$PROJECT"/);
        // One half failing never cancels the other, so a run shows what both found.
        expect(halves).toMatch(/^ {12}fail-fast: false\s*$/m);
    });

    it('answers for the build and every job that tests it in one last job, which always runs', () => {
        expect(builder).toBeDefined();
        expect(readers.length).toBeGreaterThan(0);
        expect(last?.name).toBe('Browser tests');
        expect(conditionOf(last?.body ?? '')).toBe('always()');
        expect(sorted(needsOf(last?.body ?? ''))).toEqual(
            sorted([builder, ...readers].map((job) => job?.id))
        );
        // It decides from the results alone, with no permission and nothing checked out.
        expect(last?.body).toMatch(/^ {8}permissions: \{\}\s*$/m);
        expect(last?.body).not.toMatch(/\buses:/);
    });

    it("lets no failure through in the demo's jobs", () => {
        const passing = [builder, ...readers, ...keepers, last]
            .filter((job) => /\bcontinue-on-error\b/.test(job?.body ?? 'continue-on-error'))
            .map((job) => job?.id);
        expect(passing).toEqual([]);
    });

    it('builds, visits and audits the demo under the one path it is published at', () => {
        for (const job of [builder, ...readers])
            expect(
                [...(job?.body ?? '').matchAll(/^( *)DEMO_BASE: (.+?)\s*$/gm)].map((match) => [
                    match[1]?.length,
                    match[2],
                ]),
                job?.id
            ).toEqual([[12, '/inventory-reservations/']]);
    });

    it('answers for the image and every job that scans in one last job, and leaves the scans free to be canceled', () => {
        const scans = jobs.filter(({ body }) => /uses: aquasecurity\/trivy-action@/.test(body));
        const image = jobs.find(({ body }) => /uses: docker\/build-push-action@/.test(body));
        const answer = jobs.find(({ name }) => name === 'Scan the dependencies and the image');
        expect(scans.length).toBeGreaterThan(0);
        expect(image).toBeDefined();
        expect(sorted(needsOf(answer?.body ?? ''))).toEqual(
            sorted([image, ...scans].map((job) => job?.id))
        );
        expect(answer?.body).toMatch(/^ {8}permissions: \{\}\s*$/m);
        expect(answer?.body).not.toMatch(/\buses:/);
        // A job that always runs is not stopped when its run is canceled, and a newer push waits
        // for it, so only the two short jobs that answer for the others carry the condition.
        expect(
            sorted(
                jobs
                    .filter(({ body }) =>
                        /\b(?:always|cancelled|failure)\(/.test(conditionOf(body) ?? '')
                    )
                    .map(({ name }) => name)
            )
        ).toEqual(['Browser tests', 'Scan the dependencies and the image']);
    });

    it('lets no required check pass by being skipped', () => {
        // The names the ruleset on main requires. A job that calls a shared workflow is reported by
        // its own name and then the called job's.
        const required = [
            'Lint, test and build',
            'Browser tests',
            'Scan the dependencies and the image',
            'PR message / PR title and body',
        ];
        // The script such a check runs: the results, then a failure unless each is a success.
        const REFUSAL = [
            `jq -r 'to_entries[] | "\\(.key): \\(.value.result)"' <<< "$NEEDS"`,
            `jq -e 'length > 0 and all(.[]; .result == "success")' <<< "$NEEDS"`,
        ];
        const all = [...workflows.values()].flatMap(jobsOf);
        for (const check of required) {
            const [caller, called] = check.split(' / ');
            const named = all.filter(
                ({ body }) =>
                    nameOf(body) === caller && /^ {8}uses:/m.test(body) === (called !== undefined)
            );
            expect(named.length, check).toBe(1);
            const body = named[0]?.body ?? '';
            expect(body, check).not.toMatch(/\bcontinue-on-error\b/);
            if (needsOf(body).length === 0) {
                expect(conditionOf(body), check).toBeUndefined();
                continue;
            }
            // GitHub skips a job whose needs failed, and counts a skipped required check as passed.
            // So it always runs, and its first step refuses any need that did not succeed.
            expect(conditionOf(body), check).toBe('always()');
            const first = firstStepOf(body);
            expect(first, check).not.toMatch(/^\s*(?:- )?if:/m);
            expect(first, check).toMatch(/^\s+NEEDS: \$\{\{ toJSON\(needs\) \}\}\s*$/m);
            // The whole script, so nothing above its last line can end it early with a pass.
            const script = runsIn(first).map((run) => run.split('\n').map((line) => line.trim()));
            expect(script, check).toEqual([REFUSAL]);
        }
    });

    it('deploys only the commit at the head of main, checked before the deploy job and again in it', () => {
        const gate = deployJob('head');
        const deploy = deployJob('deploy');
        /** A job's steps, each from its dash to the next, without comments. */
        const stepsIn = (body: string) => stepsOf(body).map(({ text }) => text.trim());
        // A job of its own with no environment, so a commit left out records no deployment.
        expect(/^ {8}name: (.+)$/m.exec(gate)?.[1]).toBe('Check the commit is the head of main');
        expect(gate).not.toMatch(/^ {8}environment:/m);
        expect(gate).toMatch(/^ {8}permissions:\n {12}contents: read\n(?! {12})/m);
        expect(gate).toMatch(/^ {12}head: \$\{\{ steps\.head\.outputs\.head \}\}\s*$/m);
        expect(gate).toMatch(HEAD_NEEDS);
        expect(deploy).toMatch(DEPLOY_NEEDS);
        expect(deploy).toMatch(/^ {8}if: needs\.head\.outputs\.head == 'true'\s*$/m);
        expect(deploy).toMatch(DEPLOY_PERMISSIONS);
        const check = stepsIn(gate).find((step) => /^ *id: head$/m.test(step)) ?? '';
        expect(headBlockOf(check)).toMatch(
            /gh api "repos\/\$GITHUB_REPOSITORY\/commits\/main" -q \.sha/
        );
        // The same block again as the deploy job's first step, since "Re-run failed jobs" keeps the
        // check job's first output and a merge can land after that job has run. The two read
        // exactly alike, so they cannot drift apart, and every step after it waits on its output.
        const steps = stepsIn(deploy);
        expect(steps[0]).toMatch(/^ *id: head$/m);
        expect(headBlockOf(steps[0] ?? '')).toBe(headBlockOf(check));
        for (const step of [check, steps[0] ?? '']) expect(step).not.toMatch(/\bexit 1\b/);
        expect(
            steps.findIndex((step) => /uses: actions\/deploy-pages@/.test(step))
        ).toBeGreaterThan(0);
        for (const step of steps.slice(1))
            expect(step).toContain("if: steps.head.outputs.head == 'true'\n");
        // The job that holds the token that deploys checks nothing out.
        expect(deploy).not.toMatch(/uses: actions\/checkout@/);
        expect(() => headBlockOf('- name: No script\n  uses: actions/checkout@v7')).toThrow();
    });

    it('runs the deploy on a push to main after the checks ci.yml runs when called, and ci.yml on no push', () => {
        const deployText = workflows.get('.github/workflows/deploy.yml') ?? '';
        const ciText = workflows.get('.github/workflows/ci.yml') ?? '';
        /** A workflow's triggers, by name. */
        const triggersOf = (text: string) =>
            (/^on:\n((?: {4}.*\n|[ \t]*\n)*)/m.exec(text.replace(/^[ \t]*#.*\n/gm, ''))?.[1] ?? '')
                .match(/^ {4}[a-z_]+(?=:)/gm)
                ?.map((name) => name.trim());
        expect(triggersOf(deployText)).toEqual(DEPLOY_TRIGGERS);
        expect(deployText).toMatch(/^ {4}push:\n {8}branches: \[main\]\n/m);
        expect(triggersOf(ciText)).toEqual(['pull_request', 'workflow_call']);
        expect(deployJob('checks')).toMatch(/^ {8}uses: \.\/\.github\/workflows\/ci\.yml\s*$/m);
        for (const [id, needs] of DEPLOY_CHAIN) expect(deployJob(id), id).toMatch(needs);
    });

    it('runs the checks from ci.yml, then one deploy at a time for a branch, never canceling one under way, and checks and publishes only on main', () => {
        expect(deployJob('checks')).toMatch(/^ {8}uses: \.\/\.github\/workflows\/ci\.yml\s*$/m);
        expect(workflows.get('.github/workflows/deploy.yml') ?? '').toMatch(
            /^concurrency:\n {4}group: deploy-\$\{\{ github\.ref \}\}\n {4}cancel-in-progress: false\n/m
        );
        for (const id of ['head', 'publish'])
            expect(/^ {8}if: (.+)$/m.exec(deployJob(id))?.[1], id).toBe(
                "github.ref == 'refs/heads/main'"
            );
    });

    it('tags every passing commit, and names main only the commit at the head of main', () => {
        const publish = deployJob('publish');
        const steps = stepsOf(publish).map(({ text }) => text.trim());
        const at = (pattern: RegExp) => steps.findIndex((step) => pattern.test(step));
        const commit = at(/--tag "\$IMAGE:sha-\$GITHUB_SHA"/);
        const check = at(/^ *id: head$/m);
        const main = at(/--tag "\$IMAGE:main"/);
        // Every passing commit is named for itself, so a release can name any merge whose checks
        // passed.
        expect(commit).toBeGreaterThan(-1);
        expect(steps[commit]).not.toMatch(/^(?:- )? *if:/m);
        // The head is read where the tag is made, so a job run again reads it afresh, and only the
        // head of main moves main.
        expect(check).toBeGreaterThan(-1);
        expect(check).toBeLessThan(main);
        // The check job's block, exactly.
        const gate =
            stepsOf(deployJob('head')).find(({ text }) => /^ *id: head$/m.test(text))?.text ?? '';
        expect(headBlockOf(steps[check] ?? '')).toBe(headBlockOf(gate));
        expect(headBlockOf(gate)).toMatch(/gh api /);
        expect(steps[check]).not.toMatch(/\bexit 1\b/);
        for (const step of steps.slice(check + 1))
            expect(step).toContain("if: steps.head.outputs.head == 'true'\n");
        expect(publish).toMatch(/^ {8}permissions:\n {12}contents: read\n/m);
    });
});
