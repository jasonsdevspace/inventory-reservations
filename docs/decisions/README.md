# Decision records

The decisions in this service that had a real alternative, with the option rejected, what the
choice costs, and the test or measurement behind it. Read in order, they tell the story of the
design.

1. [A ledger instead of a quantity](0001-a-ledger-instead-of-a-quantity.md): why stock is an
   append-only history rather than a number that gets changed.
2. [Row locking over serializable transactions](0002-row-lock-over-serializable.md): how
   overselling is prevented, and what the benchmark showed each option costs.
3. [Idempotency keys](0003-idempotency-keys.md): how a retried request avoids placing a second
   order, and how long that protection lasts.
4. [Checkout holds, and how they expire](0004-checkout-holds-and-expiry.md): stock set aside for a
   checkout, freed the moment it expires.
5. [Reconciliation detects, and does not repair](0005-reconciliation-detects-but-does-not-repair.md):
   how a wrong ledger is found, and why fixing it is left to a person.
6. [Tenancy is enforced twice: in the query, and again by Postgres](0006-tenancy-with-row-level-security.md):
   row level security on every table with a merchant, a service role that can never delete or
   change the schema, and the defect the second layer caught as soon as it went on.
7. [Publish only the image that was scanned](0007-publish-only-what-was-scanned.md): base images
   pinned by digest, a scan that fails on what can be fixed, acceptances that expire, and a release
   that tags the scanned image rather than building another.
8. [Visits to the demo are counted by path, with Plausible](0008-visits-are-counted-by-path.md):
   the tracker bundled from npm under one site for the domain, each address cut back to its path,
   and nothing counted when the browser sends Global Privacy Control.
9. [The demo is drawn from the design kit, in its own palette](0009-the-demo-is-drawn-from-the-design-kit.md):
   design-kit pinned from npm, its theme script named in the policy by its hash, the demo's colors
   on design-kit's roles, and what stayed the demo's own.
10. [A visitor's query runs in a copy the page can end](0010-a-visitors-query-runs-in-a-copy-the-page-can-end.md):
    a typed statement kept from the live store by a database of its own, in a worker that takes the
    page's policy and is ended when time runs out.
11. [The demo starts from a saved copy](0011-the-demo-starts-from-a-saved-copy.md): a database the
    build saves with the service's schema and roles, the parts of PGlite's file blanked to pay for
    its download, and the wait before and after on a laptop slowed to stand in for an iPad.
