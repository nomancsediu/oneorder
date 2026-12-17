<div align="center">

# ONEORDER

**One checkout. One order. No duplicates.**

The network is slow, the customer double-clicks — and still only one order is created.

[**Live website**](https://oneorder.abdnoman.com) · [GitHub repository](https://github.com/nomancsediu/oneorder)

React · Django REST Framework · PostgreSQL · Docker · Caddy (HTTPS)

</div>

---

## Purpose

In e-commerce, a duplicate order is a real problem: the customer gets charged twice, the shop ships twice, and support has to fix it manually.

This project solves one specific problem:

> **One checkout attempt must create exactly one order** — even if the customer double-clicks, the network is slow, the response is lost, the client retries, the page is refreshed, or many requests arrive at the same time.

The protection is split between frontend and backend. Disabling a button alone is not enough, because a slow network hides whether the first request already reached the server. So the browser sends an **idempotency key**, and the database enforces that one key can create at most one order.

## What I built

- A minimalist product page with 3 demo products (photo, name, price in BDT, quantity)
- A single **Place order** button with loading, success, error and "could not confirm" states
- An order receipt showing the order ID and total
- A backend checkout API that saves each order in PostgreSQL
- Protection against duplicate orders for:
  - fast double-clicks / repeated clicks
  - slow networks and network retries
  - lost responses (server committed, browser never saw it)
  - page refresh while a request is in flight
  - two tabs placing the same cart
  - 20 simultaneous requests with the same key
- Docker deployment serving the site over **HTTPS** on its own subdomain

## How duplicate orders are prevented

1. **Frontend generates one key per cart.**
   Each checkout attempt gets a UUID `Idempotency-Key`. Every retry of the same cart reuses it. If the cart changes, a new key is generated.

2. **Backend records the key inside the order transaction.**
   The server stores `(customer_id, key)` with a **unique constraint**, plus a SHA-256 hash of the request body. The key row, the order, and the stored response are written in **one database transaction**.

3. **Retries return the original answer.**
   Same key + same body → the stored response (the original order) is returned. No new order.

4. **Key misuse is rejected.**
   Same key + different body → `422`. The key cannot be reused for a different order.

5. **Concurrent requests wait, they don't duplicate.**
   A request that races an in-flight one blocks on the database row lock, then reads the committed result.

6. **Failures leave nothing behind.**
   If anything fails before commit, everything rolls back. A retry can then create the order safely, exactly once.

7. **Reloads resume the same attempt.**
   Cart, customer ID and key are saved in browser storage. After a refresh, the saved attempt is resent automatically with the same key, so the customer sees the original order.

### Scenarios

| Situation | Result |
|---|---|
| Double-click / repeated clicks | Second submit blocked on the frontend; if it reaches the server, same key returns same order |
| Slow network, client retries | Same key reused → original order returned |
| Response lost after the order was saved | Retry gets the stored response |
| Page refresh during a request | Saved attempt is restored and resent with the same key |
| 20 simultaneous requests, same key | Exactly 1 order (tested on real PostgreSQL) |
| Same key, different body | Rejected with `422` |
| Server crashes mid-checkout | Rollback — nothing saved, retry is safe |
| Two tabs, same cart | Shared key → 1 order |
| Two tabs, different carts | 2 orders (different checkouts, intended) |

## Tech stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite, plain CSS |
| Backend | Django 5.2, Django REST Framework |
| Database | PostgreSQL 16 |
| API server | Gunicorn |
| Website / HTTPS | Caddy (automatic Let's Encrypt HTTPS) |
| Local & deployment | Docker Compose |
| Tests | pytest + pytest-django (backend), Vitest + Testing Library (frontend) |
| Tooling | uv (Python), npm (Node) |

No Kafka, RabbitMQ, Redis or microservices — the system is deliberately simple: three services (`web`, `api`, `db`) and duplicate protection that lives in PostgreSQL.

## Engineering decisions

| Decision | Problem it solves |
|---|---|
| Duplicate protection in the database (unique constraint on `customer_id + key`), not in application code | "Check if it exists, then insert" is racy. The database rejects the second insert however many requests arrive at once. This was verified with a mutation test: removing the constraint makes the concurrency tests fail. |
| Key row, order and stored response written in one transaction | A crash cannot leave a key without an order, or an order without a key. |
| Insert the key inside a savepoint, then lock the existing row with `select_for_update()` | A unique violation doesn't abort the transaction, and a racing request waits for the first one, then returns its result. |
| Store the response and replay it for retries | A retry after a lost response gets the original order instead of creating a second one. |
| SHA-256 hash of the validated payload (canonical JSON, sorted keys) | Same key + different body is rejected with `422`. Key order and whitespace in JSON don't matter. |
| One-to-one link from `Order` to its idempotency key | One key can produce at most one order, enforced by the schema. |
| Bounded claim retries (3), then `409` | If the owning request keeps rolling back, the server stops instead of looping forever. |
| Money stored as integer minor units (poisha) | No floating-point rounding errors in totals. |
| Strict validation before the database | UUID header required; item/quantity/price limits; `BDT`/`USD` only; total must fit the column. Bad requests never reach the write path. |
| One error format: `{"error": {"code", "message", "details"}}` | The frontend handles every error the same way. |
| `500` responses are generic; details go to the server log only | Internal errors are not leaked to clients. |
| UUID generation has an HTTP fallback | `crypto.randomUUID()` only exists in secure contexts (HTTPS/localhost). On plain HTTP the page went blank — the fallback builds a UUID manually, so both work. |
| A ref (not state) blocks the second submit in the same tick | React state updates are async; a fast double-click could otherwise send two requests. |
| Retries only for network errors, timeouts, `409` and `5xx`, with backoff (0.5s / 1s / 2s) | Flaky networks recover automatically; errors that will never succeed are not retried. |
| "Unknown" outcome keeps the same key | If every attempt fails, the UI says the outcome is unknown — pressing the button again is still safe. |
| Cart, customer ID and key saved in `sessionStorage`; saved attempt resent automatically on reload | A refresh during a request resumes the same attempt instead of creating a new order. |
| A final rejection clears the saved attempt | A rejected order is not resent on every reload. |
| Keys shared across tabs via `localStorage`, expiring after 30 minutes | Two tabs with the same cart share one key. Expiry stops an old unfinished attempt from blocking a new order. |
| Customer ID is a random per-browser ID (hidden from the customer) | Simpler checkout, no typing mistakes. Saved with the attempt, so it stays stable even if `localStorage` is blocked. |
| Storage access always wrapped | If storage is blocked (private mode, quota), checkout still works — just without reload recovery. |
| Django ORM instead of raw SQL | The guarantees come from PostgreSQL; the ORM exposes transactions, locks and constraints without hand-written SQL. |
| Plain CSS instead of framework utility classes | Simpler to read and maintain for this team. |
| Vite dev proxy (`/api` → Django) in development | No CORS setup; the browser sees one origin. |
| Caddy for production HTTPS | Automatic certificate issuance and renewal, plus the `/api` reverse proxy — no separate Certbot setup. |
| Mutation testing (temporarily removing protections) | Proves the tests actually fail when protection is missing, instead of passing by luck. |

## Run it

### Production (Docker) — the live setup

Requirements: Docker with Compose v2, a domain pointing at the server.

```bash
git clone https://github.com/nomancsediu/oneorder.git
cd oneorder
cp .env.example .env       # then edit: strong POSTGRES_PASSWORD, DJANGO_SECRET_KEY,
                           # DJANGO_DEBUG=false, DJANGO_ALLOWED_HOSTS incl. your domain
docker compose up -d --build
docker compose ps
```

Open `https://oneorder.abdnoman.com`. The `api` container runs migrations on start. Caddy obtains the HTTPS certificate automatically once ports 80/443 are open and DNS points at the server.

> **Lesson learned:** PostgreSQL only applies `POSTGRES_PASSWORD` when its data volume is first created. Changing the password in `.env` afterwards breaks API logins (`password authentication failed`). Fix by reverting the password, or reset the volume (`docker compose down -v`) on a demo database.

### Local development (without the production web service)

```bash
docker compose up -d db api

# backend (optional, for hot reload)
cd backend
uv venv --python 3.13 .venv
uv pip install --python .venv/bin/python -r requirements.txt
POSTGRES_PORT=5434 .venv/bin/python manage.py migrate
POSTGRES_PORT=5434 .venv/bin/python manage.py runserver 8000

# frontend
cd frontend
npm install
npm run dev        # http://localhost:5173  (Vite proxies /api to Django)
```

### Try the API directly

```bash
curl -X POST https://oneorder.abdnoman.com/api/checkout/ \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(python3 -c 'import uuid;print(uuid.uuid4())')" \
  -d '{"customer_id":"c1","currency":"BDT","items":[{"sku":"JKT-001","quantity":1,"unit_price_cents":300000}]}'
```

Send it twice with the same key: you get the same order back both times.

### Host ports

| Service | Container port | Default host port | Variable |
|---|---|---|---|
| Website (Caddy) | 80 / 443 | 80 / 443 | `WEB_HOST_PORT` / `WEB_HTTPS_PORT` |
| API | 8000 | 8000 | `API_HOST_PORT` |
| PostgreSQL | 5432 | 5434 | `POSTGRES_HOST_PORT` |

Keep the database port closed in the firewall.

## Tests

```bash
# backend: 22 tests — includes 20 concurrent requests (real threads, real PostgreSQL)
cd backend && POSTGRES_PORT=5434 .venv/bin/python -m pytest -q

# frontend: 21 tests — retries, double-submit, reload recovery, blocked storage, HTTP fallback
cd frontend && npm test
```

Backend tests need the database running (`docker compose up -d db`). Concurrency tests use real threads and separate connections — not mocks — because a mocked race proves nothing.

## Project structure

```text
oneorder/
├── docker-compose.yml        # db + api + web (Caddy/HTTPS)
├── .env.example              # configuration template (never commit .env)
├── backend/
│   ├── config/               # Django settings (env-driven), URLs
│   └── orders/
│       ├── models.py         # Order, OrderItem, IdempotencyKey
│       ├── services.py       # checkout transaction, replay, locking
│       ├── serializers.py    # request validation
│       ├── views.py          # POST /api/checkout/
│       ├── errors.py         # one error format for the API
│       └── test_checkout.py  # API + 20-thread concurrency tests
└── frontend/
    ├── src/
    │   ├── App.jsx           # product page + checkout UI
    │   ├── checkout.js       # idempotent submit, retries, UUID fallback
    │   └── attemptStorage.js # reload recovery, per-browser customer ID, shared tab keys
    ├── public/products/      # product photos
    ├── Dockerfile            # build + Caddy serve stage
    └── Caddyfile             # domain, /api proxy, automatic HTTPS
```

## Known limitations

- **No authentication.** The customer ID is a random per-browser value, not a logged-in user. Anyone can submit under any ID. The brief did not ask for login; a real shop would take the customer from the session.
- **Idempotency keys never expire in the database.** A production system would clean up old keys (e.g. after 24 hours). The browser-side shared keys do expire after 30 minutes.
- **No browser end-to-end (Playwright) test.** Double-click, slow-network and refresh behaviour are covered by component/API tests and verified live, not by an automated browser test.
- **Single small server.** Demo deployment only; use backups and a managed database in production.

## Deployment notes

- Point the subdomain's `A` record at the server's public (Elastic) IP.
- Open ports **80** and **443** in the firewall/security group. Keep **5434** closed.
- Set a long random `DJANGO_SECRET_KEY`, `DJANGO_DEBUG=false`, a strong database password, and include the domain in `DJANGO_ALLOWED_HOSTS`.
- Certificates renew automatically via Caddy; the `caddy_data` volume must persist.

---

<div align="center">

**Live:** https://oneorder.abdnoman.com

One checkout. One order. No duplicates.

</div>
