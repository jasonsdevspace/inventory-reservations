# Changelog

The service follows semantic versioning. Until 1.0.0, a minor version can change the API or the schema.

Each version is released from a tag on main. The release workflow checks the tag against this file and the package version, scans again the image the deploy workflow published for that commit once CI had checked it, and tags that same image with the version. It then creates a GitHub release with the version's entry as its notes.

## 0.5.1

A security release. Deploy it in place of 0.5.0, whose image carries an old Node. The API and the schema are unchanged.

- **A current Node.** The image moves from Debian 12 to Debian 13, which brings Node 24.24.0 in place of 24.14.0 and the security fixes released between them. Distroless had stopped building the Node image 0.5.0 was built on. [Decision record 7](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0007-publish-only-what-was-scanned.md).
- **Fastify 5.12.10.** It replaces 5.12.7 and brings the security fixes released since.
- **Nothing excused in the scan.** The scan finds nothing high or critical with a fix available in the new image, so every accepted finding is removed.
- **Signed build provenance.** GitHub now signs where and how the image was built. Check it with `gh attestation verify oci://ghcr.io/jasonsdevspace/inventory-reservations:0.5.1 --repo jasonsdevspace/inventory-reservations`.
- **No rollback after a refused commit.** When Postgres refuses a serializable transaction at its commit, the service no longer sends a rollback for a transaction that has already ended, which had put a warning in the database's log.
- **Tested on Postgres 19.** CI and the Compose file now run Postgres 19. 0.5.0 was tested on Postgres 18.

## 0.5.0

The first tagged release.

- **Stock that cannot drift.** Every promise of stock is a new line in an append-only ledger, and available stock is worked out from physical stock and the ledger on every read. [Decision record 1](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0001-a-ledger-instead-of-a-quantity.md).
- **The last unit sells once.** Orders for one product take turns on a row lock, chosen over serializable transactions after the benchmark. [Decision record 2](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0002-row-lock-over-serializable.md).
- **A retry never orders twice.** A repeated request is answered from its idempotency key. [Decision record 3](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0003-idempotency-keys.md).
- **Checkout holds expire on their own.** A scheduled job records each expired hold in the ledger. [Decision record 4](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0004-checkout-holds-and-expiry.md).
- **Reconciliation reports problems and repairs none of them.** It flags any ledger that breaks the rules and leaves the fix to a person. [Decision record 5](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0005-reconciliation-detects-but-does-not-repair.md).
- **Merchants never see each other's stock.** Each is identified by an API key, Postgres row level security enforces the same boundary again, and the service runs as a role that cannot delete anything. [Decision record 6](https://github.com/jasonsdevspace/inventory-reservations/blob/main/docs/decisions/0006-tenancy-with-row-level-security.md).
- **A small, checked image.** It is distroless, built from base images pinned by digest, scanned before it is published, and published with a bill of materials and build provenance. This release is `ghcr.io/jasonsdevspace/inventory-reservations:0.5.0`.
- **A demo in your browser.** [The demo](https://jasonsdevspace.com/inventory-reservations/) runs the store's own code against Postgres in the page.
