# Operations

How to deploy the service, configure it and run its scheduled jobs. Local development needs none
of this, because `docker compose up` sets everything up with the defaults below.

## Deploying

The service ships as one distroless image. The API, the migration and the scheduled jobs are all
scripts inside it, so each is run by starting the image with a different command. Each merge to main
publishes it as `ghcr.io/jasonsdevspace/inventory-reservations:main`, and as a tag carrying the
commit, once CI has built it from base images pinned by digest and scanned it. A release adds the
version as a further tag on that same image, such as `:0.5.1`, which is the one to deploy. The bill
of materials and the build provenance are attached to the image in the registry.

```bash
docker buildx imagetools inspect ghcr.io/jasonsdevspace/inventory-reservations:main --format '{{ json .SBOM }}'
docker buildx imagetools inspect ghcr.io/jasonsdevspace/inventory-reservations:main --format '{{ json .Provenance }}'
```

In the commands below, `VERSION`, `HOST`, `DATABASE` and the names and passwords in capitals are
yours to fill in. `localhost` inside a container is the container itself, so `HOST` is an address
the container can reach, such as `host.docker.internal` for a database on the same machine under
Docker Desktop. A character in a password that means something in an address, such as `@`, is
percent-encoded there, as `%40`. `APP_DB_PASSWORD` is not an address, so it takes the password as it
is.

1. **Migrate first, as the owner.** The database has to exist already, and the owner in
   `DATABASE_URL` has to own it and be allowed to create roles.

    ```bash
    docker run --rm \
      --env DATABASE_URL='postgres://OWNER:OWNER_PASSWORD@HOST:5432/DATABASE' \
      --env APP_DB_PASSWORD='APP_PASSWORD' \
      ghcr.io/jasonsdevspace/inventory-reservations:VERSION \
      dist/postgres/migrate/migrate-cli.js
    ```

    The migration applies the schema, creates the service's role, `reservations_app`, with its
    limited rights, and installs the row level security policies. It is safe to run again, and it is
    a deployment step, never something the service does on startup. Always set `APP_DB_PASSWORD`, on
    every run. Without it, the migration sets the role's password to one published in this
    repository.

2. **Add each merchant and its stock, as the owner.** The migration adds no merchants, and a request
   whose key belongs to no merchant gets a 401. [Adding a merchant](#adding-a-merchant) has the
   commands.
3. **Start the API as the service role.** The image's default command is the API. Its
   `APP_DATABASE_URL` connects as `reservations_app`, with the password set in `APP_DB_PASSWORD`.

    ```bash
    docker run --detach --name inventory-reservations --publish 8080:8080 \
      --env APP_DATABASE_URL='postgres://reservations_app:APP_PASSWORD@HOST:5432/DATABASE' \
      ghcr.io/jasonsdevspace/inventory-reservations:VERSION
    ```

    It refuses to start with credentials that would bypass row level security, such as the owner's.

4. **Route traffic by the probes.** `GET /health` answers whether the process is alive, and
   `GET /ready` whether it can serve, database included. A database outage takes instances out of
   rotation through `/ready` without restarting them.
5. **Schedule the jobs.** Three jobs clean up, record expired holds and check the ledger, from the
   same image. [Scheduled jobs](#scheduled-jobs) has their commands and how often to run each.

The rate limit is counted in each instance, so with several instances behind a load balancer the
effective limit per key is the per-instance limit times the instance count.

### Adding a merchant

No endpoint adds a merchant or a product, and the service's role cannot, so both are written as the
owner. That takes `psql`, which the image does not include, on a machine that can reach the
database, with `DATABASE_URL` set in its shell. The database holds only a SHA-256 hash of the
merchant's API key. These commands make the key and hash it before anything is sent, so the key
itself never reaches the database or its log.

```bash
API_KEY=$(openssl rand -hex 24)
KEY_HASH=$(printf %s "$API_KEY" | openssl dgst -sha256 -r | cut -d' ' -f1)

psql "$DATABASE_URL" --single-transaction --set ON_ERROR_STOP=1 --set key_hash="$KEY_HASH" <<'SQL'
insert into merchants (id, name, api_key_hash)
values ('your-store', 'Your Store', :'key_hash');

insert into stock (merchant_id, sku, physical)
values ('your-store', 'YOUR-SKU', 25);
SQL
```

`physical` is how many units are in the warehouse, and each product takes a row of its own. Keep the
key where the merchant's own systems read their secrets, since it cannot be read back from the hash.
Once the API is running, a request with the key shows that both rows are in place.

```bash
curl localhost:8080/inventory/YOUR-SKU --header "x-api-key: $API_KEY"
```

Put the API's own address in place of `localhost:8080`. Under the default `strict` policy it answers
with 25 on hand and 25 available. A 401 means the key matches no merchant, and a 404 that the
merchant has no such product.

## Configuration

Everything is set through environment variables.

| Variable                | Used by                       | Meaning                                                                                                         | Default                                |
| ----------------------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `APP_DATABASE_URL`      | service, holds job, reconcile | connection as the restricted app role                                                                           | Compose's Postgres on `localhost:5432` |
| `PORT`                  | service                       | port to listen on                                                                                               | `8080`                                 |
| `CONCURRENCY_STRATEGY`  | service, holds job, reconcile | `none`, `row_lock` or `serializable`                                                                            | `row_lock`                             |
| `OVERSELL_POLICY`       | service, reconcile            | `strict`, `threshold:N` or `backorder:N`                                                                        | `strict`                               |
| `RATE_LIMIT_PER_MINUTE` | service                       | requests each API key may make per minute                                                                       | `600`                                  |
| `DATABASE_URL`          | migration, retention          | connection as the owner                                                                                         | Compose's Postgres on `localhost:5432` |
| `APP_DB_PASSWORD`       | migration                     | password given to the app role, the one in `APP_DATABASE_URL`                                                   | one published in this repository       |
| `SEED_DEMO`             | migration                     | `true` loads the demo merchants and stock                                                                       | unset                                  |
| `IDEMPOTENCY_RETENTION` | retention                     | how long to keep idempotency keys, longer than any caller goes on retrying                                      | `24 hours`                             |
| `HOLD_SWEEP_LOOKBACK`   | holds job, reconcile          | how far back the holds job looks for expired holds, and how long reconcile leaves one to it before reporting it | `7 days`                               |

## Scheduled jobs

Schedule the API's image with whatever runs scheduled work, such as a Kubernetes CronJob, an ECS
scheduled task or cron, and override its command with the job's script. Run retention hourly,
expire-holds every minute and reconcile daily.

| Job          | Command                                      | Environment                                                                          |
| ------------ | -------------------------------------------- | ------------------------------------------------------------------------------------ |
| retention    | `dist/postgres/idempotency/retention-cli.js` | `DATABASE_URL`, `IDEMPOTENCY_RETENTION`                                              |
| expire-holds | `dist/postgres/holds/expire-cli.js`          | `APP_DATABASE_URL`, `CONCURRENCY_STRATEGY`, `HOLD_SWEEP_LOOKBACK`                    |
| reconcile    | `dist/postgres/reconcile/reconcile-cli.js`   | `APP_DATABASE_URL`, `CONCURRENCY_STRATEGY`, `OVERSELL_POLICY`, `HOLD_SWEEP_LOOKBACK` |

Give each job the same values the API runs with. A job that connects as the service role refuses
to start with credentials that would bypass row level security, the same check the API makes.

- **Exit status is the alert.** Every job exits 0 when it succeeds and non-zero when it fails.
  Reconciliation exits 1 when it finds a problem and 2 when it could not finish, so a scheduler can
  tell a wrong ledger from a broken job without reading its output.
- **Reconciliation prints one JSON line per problem**, ready for a log pipeline to turn into
  tickets. It writes nothing, and fixing a problem is left to a person, for the reasons in
  [decision record 5](decisions/0005-reconciliation-detects-but-does-not-repair.md).
- **Reconciliation is safe to run against live traffic.** It reads each product in one consistent
  snapshot and never takes the lock orders use, so it cannot block a checkout. It reads every
  ledger in full, so at scale it can run against a read replica instead.
