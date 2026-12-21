# Security

## Reporting a vulnerability

Please report security issues privately through
[GitHub's private vulnerability reporting](https://github.com/jasonsdevspace/inventory-reservations/security/advisories/new)
rather than in a public issue.

## Supported versions

Fixes go into the latest release and the image tagged `main`. Older releases are not patched, so
upgrade to the latest to pick up a fix.

## What is in scope

This is a demonstration project, not a deployed service. Reports about the code are welcome,
especially anything that lets one merchant read or change another merchant's data, gets past the
API key check, or works around the restricted database role the service runs as.

## How it is kept safe

Each row is something that could go wrong, what stops it and what checks it. A test named here fails
if its protection is taken away. The last row is a scan, which fails when it finds a hole. The tests
and the scan run on every pull request.

| What could go wrong                                                                                                                                     | What stops it                                                                                                                                                                                                                                 | What checks it                                                                                                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone sends SQL as a product's SKU, an order or hold id, or a header, to read or change what they should not                                          | The service hands values to Postgres separately from the query, so Postgres never runs them. SQL sent as an id is stored as ordinary text.                                                                                                    | "SQL sent as a value" in [`server.test.ts`](../src/http/server/server.test.ts)                                                                                                                                 |
| A request has a missing or unknown field, a value that cannot be read as its type, or an id that is too long or holds a character Postgres cannot store | Each route has a strict format, and a request that does not match it is refused before anything is written                                                                                                                                    | "a body of the wrong shape" and "an unusual character in an id" in [`server.test.ts`](../src/http/server/server.test.ts)                                                                                       |
| One merchant reaches another's stock, orders or holds                                                                                                   | The API key decides which merchant a request acts for. Postgres checks it again, so a query that forgets the merchant still finds only that merchant's rows ([decision record 6](../docs/decisions/0006-tenancy-with-row-level-security.md)). | "tenancy" in [`server.test.ts`](../src/http/server/server.test.ts) and "row level security" in [`security.test.ts`](../src/postgres/security/security.test.ts)                                                 |
| Someone calls the API with no key, or guesses at one                                                                                                    | Every route but the two health probes needs a key. A missing key and an unknown one get the same 401.                                                                                                                                         | "refuses a request with no key" and "gives the same answer for an unknown key as for a missing one" in [`server.test.ts`](../src/http/server/server.test.ts)                                                   |
| A bug in the service deletes history or changes the tables                                                                                              | The service signs in to Postgres as a role that cannot delete stock or history, create tables or remove the rule that keeps the history unchanged                                                                                             | "least privilege" in [`security.test.ts`](../src/postgres/security/security.test.ts)                                                                                                                           |
| Text shown in the demo's query panel contains HTML or a script                                                                                          | The page draws it as text, so the browser never runs it                                                                                                                                                                                       | "shows markup as text, in a value, a column and every part of an error" in [`query.spec.ts`](../demo/e2e/query.spec.ts)                                                                                        |
| Code from another site runs on the demo's pages, or a page connects to a site it should not                                                             | Each page carries a content policy, which tells the browser what it may run and connect to. A visitor's query is held to it too.                                                                                                              | "the demo, the explainer and the not-found page run within their policy" and "answers a query in a worker held to the page's policy" in [`policy.spec.ts`](../demo/e2e/policy.spec.ts)                         |
| A query a visitor writes in the demo breaks the store above it or never ends                                                                            | It runs in a separate copy of the store, which the page can stop, as [decision record 10](../docs/decisions/0010-a-visitors-query-runs-in-a-copy-the-page-can-end.md) explains                                                                | "keeps the live store's data and rules from a statement that turns them off" and "stops a query at its time, with the page still answering, and runs the next" in [`query.spec.ts`](../demo/e2e/query.spec.ts) |
| What a visitor types in the demo leaves their browser                                                                                                   | The page sends it nowhere, and does not save it in the browser or the address                                                                                                                                                                 | "keeps a query, an answer and an error out of every request and the address, and the answer out of the log" in [`query.spec.ts`](../demo/e2e/query.spec.ts)                                                    |
| A package or the image has a known security hole                                                                                                        | A high or critical one that has a fix fails the build, unless it is accepted with a reason and an end date, as [decision record 7](../docs/decisions/0007-publish-only-what-was-scanned.md) explains                                          | "Scan the dependencies and the image" in [`ci.yml`](workflows/ci.yml)                                                                                                                                          |

Code scanning runs CodeQL's default queries on every pull request, which include SQL built from a
request. It is a second look, and the tests are what hold these rules.

Some changes need the thinking done before the code. One that takes a new input a visitor controls,
changes a page's content policy or stores new data gets a threat model on its issue before it is
built. That is a short list of what could go wrong, what will stop it and which test will show that
it does.
