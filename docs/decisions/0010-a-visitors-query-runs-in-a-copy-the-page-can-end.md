# 10. A visitor's query runs in a copy the page can end

**Status:** accepted

## Context

The demo's strongest evidence is a question the visitor chose. "Write your own query" lets them type
a statement, run it as the store's service role, and read what Postgres answers.

The page's database is one session that belongs to the owner and only switches to the service role,
so a typed statement can switch back, even from inside a block of code. It could then turn off the
rules the live store and "Try to break it" depend on, or leave a transaction open under the next
order. The real service is not open to this, since it logs in as the service role. A search of the
statement for forbidden words would not close it, since a statement can build its text as it runs.

Postgres's own time limits do not fire in a browser, and nothing cancels a running statement. An
endless one on the page's main thread would freeze the tab, and any "Stop" button with it.

The statement, and through it every value, column name and error, is a visitor's input, and may have
been written by someone else who asked them to paste it.

## Options

**Where it runs.** On the live store's own database, with the statement checked or its transaction
rolled back. On a second database on the main thread. Or on a second database in a worker.

**What the second database holds.** The demo's opening data, set up from scratch, or the live store
as it stands.

**How the worker gets a content policy.** GitHub Pages sends no policy header, so a worker started
from its file's address has none, whatever the page's markup says. It could go without one, or start
from a one-line `blob:` module that imports the file, which gives it the page's.

## Decision

**A second database, in a worker the page can end.** Ending the worker is the one thing that stops a
statement, so the page keeps the clock and ends it after five seconds, or when the visitor presses
"Stop". The copy goes with it, and the next query takes a new one. "Reset the copy" does the same,
which clears every table, rule, role, setting and open transaction at once, where undoing them one
by one would miss some. A message still on its way from an ended worker is ignored.

**The store as it stands.** On the first run the page takes its turn in the live session's queue, so
the copy never falls inside an order, saves the database in memory and hands it to the worker with
the files it already compiled. A visitor can place an order and find it with a query. Opening a
saved copy took about a third of a second on an iPad, where setting one up from scratch took about
six.

**Each statement starts as the service role, and the owner is not offered.** Before each one the
worker rolls back, names the session's own user again, takes the service role and names the store
chosen on the page. When one of those fails, because a statement broke it, nothing is sent and the
copy is ended. A statement can still switch away, which the page says, and in a copy that costs the
store nothing. The owner can read and write the database's own files, so the page does not hand that
login out.

**One statement, and an answer cut before it leaves the worker.** The statement goes through the
extended protocol, which takes one at a time, gives values as text, so two columns of one name and a
very large number both arrive whole, and stops at a row limit. The page asks for one row past the
hundred it shows, which says whether there were more. A value is cut at 100 characters, each part of
an error at 1,000 and a whole answer at 100,000. What crosses to the page is text and numbers, and
the page draws all of it as text.

**The page's policy, through a `blob:` module.** The policy adds `worker-src 'self' blob:` and
nothing else, and the worker is refused code built from text and a connection to another site, as the
page is.

**The query log keeps the statement and never an answer.** One press holds the statement, cut at
2,000 characters, the role it started as, its time, its count of rows and an error's named fields.
The page never reads a statement from its address and never writes one there.

## Consequences

- What a visitor changes does not show in the store above, and an order placed after the copy was
  made is not in it. The panel says both, and says to reset the copy.
- A stopped query loses the visitor's changes in the copy. The page says so, on the page and to a
  screen reader.
- A second database takes memory of its own, so it starts only on the first run. One statement can
  still use a great deal before the clock stops it, and a small phone may reload the tab, which
  loses only the demo's state.
- The closed panel is under 1 KB of gzipped script with the page. The panel is about 5 KB more when
  it is opened, and the worker about 130 KB on the first run, since it carries a PGlite client of
  its own where the page's is in the page's own script.
- The files Postgres starts from are kept for the visit, since each new copy needs them.
- The limits are the page's own. The service has a five second limit on a statement too, which
  Postgres enforces there and cannot in a browser.
- A write that gives back more than 100 rows is reported as rows found and not as rows changed,
  since its answer was stopped at the limit and Postgres gives no count by then.

## How it is tested

- Unit tests run the worker's own file on Postgres under Node, with each message cloned as a browser
  clones it. They hold the limits on rows, values, errors and answers, a statement that turns off
  the ledger's trigger to leave the live store refusing an oversell, and the role and the store each
  query starts with after statements that change both.
- Unit tests of the page's side end a query at its time and not before, start no worker when one is
  stopped while the store is being saved, and ignore an answer from a worker that was ended.
- A browser test stops an endless query by time while the store above takes an order, and finds that
  order from the next query. Others stop one by press and hold markup in a value, a column name and
  an error to text.
- Browser tests find no request for the panel's code before it opens or the worker's before a run,
  and no marker from a query, an answer or an error in any request, in the address or in storage.
- The policy test runs a query in the worker, then tries code built from text, a connection to
  another site and an import from one inside it, and finds each refused.
