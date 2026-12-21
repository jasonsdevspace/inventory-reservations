# 11. The demo starts from a saved copy, on a cut-down copy of PGlite's file

**Status:** accepted

## Context

On every visit, Postgres set up a blank database in the browser, and the page then applied the
service's schema and roles to it. On an iPad that took more than six seconds, against about one on a
Mac, with the live store hidden behind a loading card until it was done. The files arrived quickly.
The setup was nearly all of the wait.

PGlite, the Postgres the page runs, can save a database as an archive and open it again. In a trial
on the same iPad, before this was built, the demo's own database opened from one in about a third of
a second. As it comes, though, such a copy adds about 4.4 MB to a first visit of about 5, so on a
slow connection the store would appear later than before.

## Options

**What the page starts from.** A blank database, as before. A saved copy as it comes. Or a saved
copy made small, with files the page no longer uses taken out of the download.

**How the two are used.** The copy alone, or a race between the copy and a blank start, whichever is
ready first.

**Where the copy is kept.** Committed to the repository, or made by the build.

## Decision

**A small saved copy, made by the build.** `demo/src/saved-copy.ts` starts the installed PGlite,
applies the same `schema.sql` and `roles.sql` the migration applies, and saves the result for the
dev server, the build and the unit tests alike. It keeps the log Postgres writes ahead small, drops
the template databases and takes a checkpoint first. The copy is never committed, since PGlite opens
one that another version saved without complaint, and an old one would go unseen.

**The demo's own data goes in on the page.** Its dates are then the visitor's and not the build's.

**A cut-down copy of PGlite's data file.** Three parts the page has no use for are filled with
zeros: the script a blank database is set up from, the files extensions are built with, and the
libraries that convert text between UTF-8 and any encoding but LATIN1. PGlite refuses the file at
any other size, so they are filled and not removed, and zeros compress to almost nothing. PGlite's
setup program, `initdb.wasm`, is not downloaded at all.

**The service role's password is fixed text.** Its hash is in a public file, so it is made from
words that are no secret and never from the environment. Nothing in the page logs in with it.

**The options turned down.** A copy as it comes loses on a slow connection. A race between the two
keeps every file of before, adds the copy and runs a second Postgres.

## Measurements

What each database file comes to with `gzip -6`. For the three files of before, the total is within
1% of what GitHub Pages sends:

| File           | Before  | After   |
| -------------- | ------- | ------- |
| `pglite.wasm`  | 3.24 MB | 3.24 MB |
| `initdb.wasm`  | 0.13 MB | none    |
| `pglite.data`  | 1.84 MB | 0.84 MB |
| The saved copy | none    | 1.03 MB |
| **Together**   | 5.21 MB | 5.11 MB |

From opening the page to an order placed, in Chromium on a laptop, the middle of three runs. The
slow processor is the laptop's slowed eight times. It stands in for an iPad and is not a timing on
one:

| Connection | Processor | Before | After  |
| ---------- | --------- | ------ | ------ |
| No limit   | as it is  | 0.7 s  | 0.3 s  |
| No limit   | slow      | 5.6 s  | 1.9 s  |
| Slow 4G    | as it is  | 32.9 s | 31.9 s |
| Slow 4G    | slow      | 37.7 s | 33.4 s |

## Consequences

- A visitor's own query that converts text between UTF-8 and one of the encodings taken out gets an
  error, and the next query is answered. Before, it stopped the copy the query ran in, so no
  conversion that worked is lost. One between two other encodings, such as SJIS to EUC_JP, still
  stops the copy, as it did before.
- The list of databases holds one where it held three, and a plain `create database` fails, since
  the template it copies is gone. The service's role could never create one.
- The page ships a changed copy of PGlite's file, so an upgrade of PGlite can move or rename a part.
  The budget on the files is there to notice.
- An edit to the SQL shows in the dev server only after it is started again.
- The build still puts PGlite's own `pglite.data` and `initdb.wasm` beside the page, since PGlite's
  code names them. The page never downloads them.

## What would change the choice

- PGlite fixes the encodings, so that taking them out costs a visitor something.
- PGlite sets up a blank database about as fast as it opens a saved one, or ships a smaller data
  file of its own.

## How it is tested

- The unit tests start Postgres from the same two files a visitor downloads, so the tests of the
  roles, the rules and the refusals run on the saved copy.
- The build fails when the gzipped database files go over a budget. The budget is set close enough
  to their size that leaving in any one of the three parts goes over it, so a part that is no longer
  found is noticed.
- Browser tests fail each file in turn, the saved copy included. One that is lost, missing or short
  is reported in the same words, whichever file it is.
- A unit test and a browser test ask for an encoding that was taken out, and find an error and the
  next query answered.
