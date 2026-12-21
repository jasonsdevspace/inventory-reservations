# Call the API from a terminal

With the service running, as the README says under [Run the service](../README.md#run-the-service),
every request but `GET /health` and `GET /ready` needs an API key. The demo data includes two
merchants, **Acme** (`demo-key-acme`) and **Globex** (`demo-key-globex`). Acme starts with these
four products, and Globex with 11 of its own `DEMO-1`.

| SKU              | On hand | Already reserved | Available |
| ---------------- | ------- | ---------------- | --------- |
| `DEMO-1`         | 5       | 0                | 5         |
| `DEMO-SCARCE`    | 1       | 0                | 1         |
| `DEMO-PLENTIFUL` | 500     | 0                | 500       |
| `DEMO-COMMITTED` | 10      | 3                | 7         |

## All endpoints

| Endpoint                         | What it does                                    |
| -------------------------------- | ----------------------------------------------- |
| `GET /inventory/:sku`            | Stock on hand, reserved and available           |
| `POST /orders`                   | Reserve stock for an order                      |
| `POST /orders/:id/shipments`     | Ship some or all of an order                    |
| `POST /orders/:id/cancellations` | Release some or all of an order                 |
| `POST /holds`                    | Set stock aside for a checkout                  |
| `POST /holds/:id/extensions`     | Give an active checkout more time               |
| `POST /holds/:id/conversions`    | Turn a hold into an order                       |
| `POST /holds/:id/releases`       | End a hold early, when a cart is abandoned      |
| `GET /health`                    | Whether the process is alive                    |
| `GET /ready`                     | Whether it can serve traffic, database included |

## A walk through it

Run the steps in order on fresh demo data, since some start from what an earlier step left. To start
fresh, run `docker compose down` and then `docker compose up -d`, since the database is kept in
memory.

Responses are shown formatted below. Add `| jq` to a command if you have it installed.

### 1. Check stock, where reserved units are not for sale

`DEMO-COMMITTED` has ten on hand, but three are reserved for an order that has
not shipped, so seven are available. `held` counts units set aside in checkouts, covered in step 6.

```bash
curl localhost:8080/inventory/DEMO-COMMITTED \
  --header 'x-api-key: demo-key-acme'
```

It answers this.

```json
{
    "sku": "DEMO-COMMITTED",
    "onHand": 10,
    "reserved": 3,
    "held": 0,
    "available": 7
}
```

### 2. Place an order, and send it again without placing it twice

The idempotency key makes the request safe to retry for as long as the key is kept, which is 24
hours by default.

```bash
curl localhost:8080/orders \
  --header 'x-api-key: demo-key-acme' \
  --header 'content-type: application/json' \
  --header 'idempotency-key: first-order' \
  --data '{ "sku": "DEMO-1", "orderId": "order-1", "quantity": 2 }'
```

It answers this.

```json
{
    "entries": [
        { "sku": "DEMO-1", "orderId": "order-1", "quantity": -2, "reason": "order_placed" }
    ],
    "physicalDelta": 0
}
```

Run the same command again. You get the same answer and no second order is placed. Add `--include`
to see the `idempotency-replayed: true` header that marks it as a repeat.

### 3. Ship it, which lowers stock on hand but not available stock

The goods leave the warehouse, so stock on hand drops from 5 to 3. Available stock
stays at 3, because those two units were already spoken for.

```bash
curl localhost:8080/orders/order-1/shipments \
  --header 'x-api-key: demo-key-acme' \
  --header 'content-type: application/json' \
  --data '{ "sku": "DEMO-1", "quantity": 2 }'

curl localhost:8080/inventory/DEMO-1 \
  --header 'x-api-key: demo-key-acme'
```

The second command answers this.

```json
{
    "sku": "DEMO-1",
    "onHand": 3,
    "reserved": 0,
    "held": 0,
    "available": 3
}
```

### 4. Ask for more than exists, and the order is refused with a 409

The order is refused with a 409 that says what was available.

```bash
curl localhost:8080/orders \
  --header 'x-api-key: demo-key-acme' \
  --header 'content-type: application/json' \
  --data '{ "sku": "DEMO-SCARCE", "orderId": "order-2", "quantity": 4 }'
```

It answers this.

```json
{
    "error": {
        "kind": "insufficient_salable",
        "requested": 4,
        "available": 1
    }
}
```

### 5. Switch merchants, and see only that merchant's stock

Globex has its own `DEMO-1`, untouched by anything Acme did.

```bash
curl localhost:8080/inventory/DEMO-1 \
  --header 'x-api-key: demo-key-globex'
```

It answers this.

```json
{
    "sku": "DEMO-1",
    "onHand": 11,
    "reserved": 0,
    "held": 0,
    "available": 11
}
```

### 6. Hold stock at checkout, where a hold paid in time always becomes an order

Set the last unit of `DEMO-SCARCE` aside while a shopper pays. It stops being available straight
away, and the hold expires on its own after 15 minutes if nobody pays.

```bash
curl localhost:8080/holds \
  --header 'x-api-key: demo-key-acme' \
  --header 'content-type: application/json' \
  --data '{ "sku": "DEMO-SCARCE", "holdId": "cart-1", "quantity": 1 }'

curl localhost:8080/inventory/DEMO-SCARCE \
  --header 'x-api-key: demo-key-acme'
```

The second command answers this.

```json
{
    "sku": "DEMO-SCARCE",
    "onHand": 1,
    "reserved": 0,
    "held": 1,
    "available": 0
}
```

When the payment goes through, convert the hold into an order. This never fails for lack of
stock, because the unit was already set aside. A hold that has expired is answered with a 410 and
the quantity available instead.

```bash
curl localhost:8080/holds/cart-1/conversions \
  --header 'x-api-key: demo-key-acme' \
  --header 'content-type: application/json' \
  --header 'idempotency-key: pay-cart-1' \
  --data '{ "sku": "DEMO-SCARCE", "orderId": "order-3" }'
```

The unit now shows under `reserved` instead of `held`, and ships like any other order.

### 7. Break the ledger on purpose, so reconciliation finds it and a person fixes it

Write an entry straight into the database as its owner, the way a hand-written fix or a bug might.
This one cancels five units of an order that never reserved any.

```bash
docker compose exec postgres psql -U reservations -c \
  "insert into reservations (merchant_id, sku, order_id, quantity, reason)
   values ('acme', 'DEMO-PLENTIFUL', 'order-9', 5, 'order_canceled')"
```

Run reconciliation the way production would, through the image.

```bash
docker compose run --rm reconcile
```

It answers this.

```json
{
    "merchantId": "acme",
    "kind": "order_over_released",
    "sku": "DEMO-PLENTIFUL",
    "orderId": "order-9",
    "net": 5
}
```

It exits with status 1, which is what a scheduler would alert on. It does not fix anything. A
person decides the cancellation was entered by mistake, and records that with a compensating
entry, so the mistake and its fix both stay in the history.

```bash
docker compose exec postgres psql -U reservations -c \
  "insert into reservations (merchant_id, sku, order_id, quantity, reason)
   values ('acme', 'DEMO-PLENTIFUL', 'order-9', -5, 'adjustment')"

docker compose run --rm reconcile
```

The second run reports nothing wrong and exits 0.
