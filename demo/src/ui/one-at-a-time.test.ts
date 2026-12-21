import { describe, expect, it } from 'vitest';

import { oneAtATime } from './one-at-a-time.js';

/** Lets every promise that has settled reach what waits on it. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('work started by a timer', () => {
    it('skips a run while the last is still going, and runs again once it has ended', async () => {
        const runs: (() => void)[] = [];
        const start = oneAtATime(() => new Promise<void>((resolve) => runs.push(resolve)));
        start();
        start();
        expect(runs).toHaveLength(1);
        runs[0]?.();
        await settled();
        start();
        expect(runs).toHaveLength(2);
    });

    // Vitest fails a run that leaves a rejection unhandled, so one that escaped would show here.
    it('runs again after a run that failed', async () => {
        let runs = 0;
        const start = oneAtATime(() => {
            runs += 1;
            return Promise.reject(new Error('gone'));
        });
        start();
        await settled();
        start();
        await settled();
        expect(runs).toBe(2);
    });
});
