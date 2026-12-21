# Contention benchmark

Run `npm run bench` with the containers up to reproduce it. The raw results are in
[results.json](results.json). Absolute numbers depend on the machine, so what carries over is the
comparison between the strategies.

| Recorded   | Commit    | Machine                | Postgres | Node     |
| ---------- | --------- | ---------------------- | -------- | -------- |
| 2026-12-21 | `52eb10f` | Apple M2 Max, 12 cores | 19.0     | v24.22.2 |

Each scenario places 600 single-unit orders through the store, as the service role.
It runs 3 times after an unmeasured warm-up, and the run with the median throughput is shown.
There is always enough stock, so an order that gave up was refused by the strategy, not by an empty shelf.
Latency is per order as the caller sees it, waiting and retries included.

## One unit, many buyers

Buyers race for a single unit of stock, over repeated trials.

| Strategy     | Buyers | Trials | Fewest accepted | Most accepted |
| ------------ | ------ | ------ | --------------- | ------------- |
| none         | 12     | 25     | 11              | 12            |
| row lock     | 12     | 25     | 1               | 1             |
| serializable | 12     | 25     | 1               | 1             |

## A hot product

Every buyer orders the same SKU, as in a flash sale.

| Buyers | Row lock orders/s | Row lock p99 ms | Serializable orders/s | Serializable p99 ms | Retries per order | Gave up |
| ------ | ----------------- | --------------- | --------------------- | ------------------- | ----------------- | ------- |
| 1      | 414               | 3.5             | 433                   | 3.16                | 0.00              | 0       |
| 2      | 737               | 5.47            | 404                   | 26.9                | 0.06              | 2       |
| 4      | 743               | 9.81            | 371                   | 377.78              | 0.14              | 4       |
| 8      | 741               | 18.05           | 365                   | 569.98              | 0.36              | 9       |
| 16     | 735               | 30.6            | 379                   | 607.17              | 0.67              | 20      |
| 32     | 723               | 66.98           | 374                   | 669.91              | 1.22              | 35      |

## No contention

Each buyer orders a different SKU, so nobody waits on anybody. This is the baseline cost of
each strategy when there is no race.

| Buyers | Row lock orders/s | Row lock p99 ms | Serializable orders/s | Serializable p99 ms | Retries per order | Gave up |
| ------ | ----------------- | --------------- | --------------------- | ------------------- | ----------------- | ------- |
| 1      | 431               | 3.12            | 452                   | 3.24                | 0.00              | 0       |
| 2      | 1191              | 2.06            | 728                   | 24.43               | 0.13              | 0       |
| 4      | 2041              | 2.55            | 803                   | 52.34               | 0.22              | 1       |
| 8      | 3173              | 3.9             | 837                   | 161.06              | 0.41              | 0       |
| 16     | 4242              | 6.28            | 831                   | 311.93              | 0.57              | 1       |
| 32     | 5320              | 9.57            | 655                   | 527.16              | 1.10              | 3       |
