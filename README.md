# ONEORDER

ONEORDER is a small order processing system built with React, Django REST Framework and PostgreSQL.

The main goal is simple: one checkout attempt should create only one order, even when customers double-click, face slow networks, retry requests or reload the page.

The system uses UUID-based idempotency keys, database constraints, atomic transactions and request fingerprinting to prevent duplicate orders.

It also includes real PostgreSQL concurrency tests to verify the behaviour under simultaneous requests.

The project focuses on practical software engineering decisions rather than unnecessary infrastructure.

Stack: React + Vite (frontend, plain CSS), Django REST Framework (backend), PostgreSQL 16 (database), Docker Compose (local development).

## How duplicates are prevented

1. The client generates a UUID `Idempotency-Key` per checkout attempt and
   reuses it on every retry of the same cart.
2. The server stores `(customer_id, key)` with a unique constraint and a hash of
   the request body, in the same transaction as the order.
3. A replay with the same key and body returns the stored response.
   A different body with the same key returns `422`.
   A request that races an in-flight one waits on the database row lock.
4. If a request fails before commit, nothing is stored, so a retry can
   create the order safely.

## Run with Docker Compose

Requirements: Docker with Compose v2.

```bash
docker compose up -d --build      # the api container runs migrate on start
curl -X POST localhost:8000/api/checkout/ \
  -H 'Content-Type: application/json' \
  -H "Idempotency-Key: $(python3 -c 'import uuid;print(uuid.uuid4())')" \
  -d '{"customer_id":"c1","currency":"USD","items":[{"sku":"BOOK-001","quantity":2,"unit_price_cents":1250}]}'
docker compose down        # stop; add -v to also delete database data
```

Host ports (override in `.env` if they clash with local services):

| Service | Container port | Default host port | Variable |
|---|---|---|---|
| PostgreSQL | 5432 | 5434 | `POSTGRES_HOST_PORT` |
| API | 8000 | 8000 | `API_HOST_PORT` |

## Run locally without Docker

Backend (needs a PostgreSQL reachable with the variables in `.env.example`):

```bash
docker compose up -d db
cd backend
uv venv --python 3.13 .venv        # or: python3 -m venv .venv
uv pip install --python .venv/bin/python -r requirements.txt
POSTGRES_PORT=5434 .venv/bin/python manage.py migrate
POSTGRES_PORT=5434 .venv/bin/python manage.py runserver 8000
```

Frontend (Vite proxies `/api` to `localhost:8000`):

```bash
cd frontend
npm install
npm run dev        # http://localhost:5173
```

## Tests

```bash
# backend: 24 tests, includes 20-thread concurrency tests on real PostgreSQL
cd backend && POSTGRES_PORT=5434 .venv/bin/python -m pytest -q

# frontend: retry logic and checkout UI behaviour
cd frontend && npm test
```

The backend tests need the PostgreSQL container running (`docker compose up -d db`).

## Deployment notes

- Set `DJANGO_SECRET_KEY` to a long random value, `DJANGO_DEBUG=false`, and
  `DJANGO_ALLOWED_HOSTS` to your domain. The defaults are for local use only.
- The `web` service (Caddy) serves the built frontend, forwards `/api/` to the
  Django service, and handles automatic HTTPS (Let's Encrypt) for the
  production domain in `frontend/Caddyfile`. Point the domain's A record at
  the server, put the domain in `DJANGO_ALLOWED_HOSTS`, and open ports 80 and
  443 in the firewall. Keep the database port closed to the public.
- Run `migrate` before starting new API containers. The current Compose file
  runs it on every start, which is fine for one instance.
- Use a managed PostgreSQL or a volume with backups. Do not use the default
  database password outside local development.
- Not yet covered: TLS termination, authentication, rate limiting, and
  horizontal scaling of the API (the idempotency guarantee holds across
  workers because it lives in PostgreSQL).
