/**
 * Work to start again and again, which does nothing when its last run is still going. A run that
 * fails frees the next one and rejects nowhere, since nobody waits on a run started by a timer.
 */
export const oneAtATime = (work: () => Promise<unknown>) => {
    let running = false;
    const free = () => {
        running = false;
    };
    return () => {
        if (running) return;
        running = true;
        void work().then(free, free);
    };
};
