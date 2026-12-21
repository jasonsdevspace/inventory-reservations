/*
 * What one run of a visitor's query may take, in a file of its own, since the page and the worker
 * both read it and the page must never load the worker's code.
 */

/** How long one statement may run, from when it is sent to a copy that is ready for it. */
export const LONGEST_RUN_MS = 5000;

/** The most rows the page is given. One more is asked for, which says whether there were more. */
export const MOST_ROWS = 100;

/** The most characters of one value, of each part of an error, and of a whole answer. */
export const LONGEST_VALUE = 100;
export const LONGEST_PART = 1000;
export const LONGEST_ANSWER = 100_000;

/** The most characters of a statement the query log keeps. */
export const LONGEST_LOGGED = 2000;
