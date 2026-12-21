import type { Page } from '@playwright/test';

/**
 * Records each message a screen reader would read as it arrives: the words of every element added
 * inside a live region, one message for each, so the same words added twice are two messages.
 */
export const recordMessages = (page: Page) =>
    page.addInitScript(`
        const messages = [];
        const live =
            '[aria-live]:not([aria-live="off"]), [role="status"], [role="alert"], [role="log"]';
        new MutationObserver((records) => {
            for (const record of records) {
                const region = record.target.closest?.(live);
                if (!region) continue;
                for (const node of record.addedNodes) {
                    const words = (node.textContent ?? '').replace(/\\s+/g, ' ').trim();
                    if (words !== '') messages.push(words);
                }
            }
        }).observe(document, { childList: true, subtree: true });
        window.messages = messages;
    `);

/** Every message so far, in order. */
export const messages = (page: Page) => page.evaluate<string[]>('window.messages');
