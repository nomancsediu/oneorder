<div align="center">

# ONEORDER

**One checkout. One order. No duplicates.**

[![Live](https://img.shields.io/badge/Live-oneorder.abdnoman.com-2563eb)](https://oneorder.abdnoman.com)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)
![Django](https://img.shields.io/badge/Django-5.2-092E20?logo=django&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-4169E1?logo=postgresql&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-Compose-2496ED?logo=docker&logoColor=white)
![HTTPS](https://img.shields.io/badge/HTTPS-Caddy-22c55e?logo=caddy&logoColor=white)

[Live website](https://oneorder.abdnoman.com) · [GitHub](https://github.com/nomancsediu/oneorder)

</div>

---

## Purpose

A duplicate order means a customer is charged twice and the shop ships twice. In this project, **one checkout attempt creates exactly one order** — even with double-clicks, slow networks, retries, lost responses, page reloads, or 20 simultaneous requests.

## What I built

- Minimal product page: 3 demo products with photos and BDT prices
- One **Place order** button with loading, success, error and “could not confirm” states
- Checkout API (`POST /api/checkout/`) that saves orders in PostgreSQL
- Duplicate protection on **both** frontend and backend
- Reload recovery, two-tab protection, and HTTPS deployment

## How it prevents duplicates

1. Frontend creates one UUID `Idempotency-Key` per cart and reuses it on every retry.
2. Backend stores `(customer_id, key)` with a **unique constraint**, plus a SHA-256 hash of the request body — in the **same transaction** as the order.
3. Same key + same body → the original stored response is returned.
4. Same key + different body → rejected with `422`.
5. Concurrent requests wait on the database row lock, then get the committed result.
6. If anything fails before commit, everything rolls back — a retry is safe.
7. After a reload, the saved cart + key are restored and resent automatically.

**Stack:** React + Vite + plain CSS · Django REST Framework · PostgreSQL 16 · Gunicorn · Caddy (automatic HTTPS) · Docker Compose. Deliberately no Kafka/Redis/microservices.

## Engineering decisions

| Decision | Why |
|---|---|
| Uniqueness in PostgreSQL (`customer_id + key`), not app-level check-then-insert | App checks race. The DB rejects the second insert. Mutation-tested: removing the constraint fails the concurrency tests. |
| Key + order + stored response in one transaction | No half-written state after a crash. |
| Savepoint insert + `select_for_update()` on the existing row | A conflict doesn't abort the transaction; racing requests wait, then replay. |
| Store and replay the response | Lost response → retry gets the original order. |
| SHA-256 of canonical payload | Same key, different body is detected (`422`). |
| Bounded claim retries (3), then `409` | No infinite loop if the owner keeps rolling back. |
| Money as integer poisha | No float rounding in totals. |
| Strict validation (UUID header, limits, currency, total cap) | Bad requests never reach the write path. |
| One error format; generic `500`s | Frontend handles errors uniformly; internals aren't leaked. |
| Ref guards double-submit; retry only network/timeout/`409`/`5xx` with backoff | Button-disable alone is not enough on slow networks. |
| Cart + customer ID + key in `sessionStorage`; auto-resend after reload | Refresh resumes the same attempt instead of ordering twice. |
| Shared key across tabs (`localStorage`, 30-min expiry) | Two tabs, same cart → one order. |
| Per-browser customer ID, hidden field | Simpler checkout; no typed/wrong IDs. |
| UUID fallback for insecure HTTP | `crypto.randomUUID()` is missing on HTTP — this caused a blank page, now fixed. |
| Django ORM, plain CSS | Guarantees come from PostgreSQL; ORM exposes them. Semantic CSS is easier to read than long utility strings. |
| Caddy for HTTPS | Automatic certificate + renewal and `/api` proxy. |

## Run it

**Production (Docker, HTTPS domain):**

```bash
git clone https://github.com/nomancsediu/oneorder.git
cd oneorder
cp .env.example .env   # set strong POSTGRES_PASSWORD + DJANGO_SECRET_KEY,
                       # DJANGO_DEBUG=false, domain in DJANGO_ALLOWED_HOSTS
docker compose up -d --build
```

Open https://oneorder.abdnoman.com (ports 80/443 open, DB port **5434 kept closed**).

> Lesson: PostgreSQL applies its password only when the volume is first created. Changing `.env` afterwards breaks logins — revert the password or reset the demo volume.

**Local development:**

```bash
docker compose up -d db api
cd frontend && npm install && npm run dev   # http://localhost:5173 (proxies /api)
```

**API try:**

```bash
curl -X POST https://oneorder.abdnoman.com/api/checkout/ \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(python3 -c 'import uuid;print(uuid.uuid4())')" \
  -d '{"customer_id":"c1","currency":"BDT","items":[{"sku":"JKT-001","quantity":1,"unit_price_cents":300000}]}'
```

Send twice with the same key — same order both times.

## Tests

```bash
cd backend  && POSTGRES_PORT=5434 .venv/bin/python -m pytest -q   # 22 tests
cd frontend && npm test                                          # 21 tests
```

Backend concurrency tests use 20 real threads on real PostgreSQL. Frontend tests cover retries, double-submit, reload recovery, blocked storage and the HTTP UUID fallback.

## Limitations

- No authentication — customer ID is per-browser, not a logged-in user (not in the brief).
- DB idempotency keys never expire (browser shared keys expire in 30 min).
- No Playwright browser E2E test; behaviour is covered by component/API tests and verified live.

<div align="center">

**Live:** https://oneorder.abdnoman.com · One checkout. One order. No duplicates.

</div>
