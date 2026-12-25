# Tomato Live

Tomato Live is a backend for food delivery. It takes orders, finds nearby riders when food is ready, and lets customers follow deliveries and see an estimated arrival time. The API uses Node.js and Express, PostgreSQL for application data, and Redis for live rider locations.

## Local setup

Requirements: Node.js 22, npm, Docker and Docker Compose.

First, get the code and install its dependencies:

```bash
git clone https://github.com/cjsai001/tomato-live.git
cd tomato-live
npm ci
```

Copy `.env.example` to `.env`. Set your own database password and JWT secret. Set `WEBHOOK_SECRET` to the mock payment secret supplied by the evaluator. For Gemini support, configure `GEMINI_API_KEY` and `GEMINI_MODEL`. Enable `ENABLE_EVAL=true` only for synthetic evaluation/testing. Never commit real secrets.

Start PostgreSQL and Redis, then start the API:

```bash
docker compose up -d
npm start
```

The server initializes the database schema automatically. Open:
- Health: http://localhost:3000/health
- API docs: http://localhost:3000/docs
- OpenAPI JSON: http://localhost:3000/openapi.json

## Test identities

With evaluation mode enabled, call `POST /api/eval/actors` with this request body:

```json
{"riders":2,"restaurants":1,"customers":1,"near":{"lat":13.08,"lng":80.27},"rider_capacity":2}
```

Use the returned `id` and `token` for each actor. Add `Authorization: Bearer <token>` to protected requests, or enter the token in Swagger's Authorize dialog. The tokens are generated at runtime rather than committed to the repository.

## API flow

An order goes from payment and preparation to rider assignment and delivery. Here is the usual sequence:

1. Create an order using a customer token and an `Idempotency-Key` header. Send `restaurant_id`, `total`, `pickup` and `delivery` coordinates.
2. Send the mock payment webhook with a valid `X-Signature` header.
3. Restaurant changes the order from PLACED to ACCEPTED and READY.
4. Online riders send location pings, fetch their offers and accept within 30 seconds.
5. The assigned rider updates the order to PICKED_UP and DELIVERED.
6. The customer subscribes to `/api/orders/:id/track` with a bearer token using an SSE-capable HTTP client.
7. Customer can call `/api/support/ask` with `order_id` and `question`.

The complete request and response formats are available at `/docs`.

## Running tests

Keep `npm start` running in the first terminal. Enable evaluation mode and configure a working Gemini key for the full suite.
Tests create synthetic records; use a disposable local database.

```bash
npm test
node simulator.js
```

The integration tests verify the normal order flow, authorization, signed payments and replay rejection, illegal transitions, double acceptance, rider capacity, offer expiry, tracking and AI tool calling. The simulator defaults to 200 orders and 100 moving riders; `ORDERS` and `RIDERS` can override these counts.

### Verified local results

- 200 orders / 100 riders: 19.8 seconds, no double assignments or capacity violations.
- 300 orders / 100 riders: 39.9 seconds, no double assignments or capacity violations.
- Fresh database startup: all five tables created and integration test passed.

## Feature status

The core flow has been tested locally: role-based access, safe order retries and state changes, payment verification, expiring rider locations, dispatch and offer expiry, concurrent assignment checks, live tracking with ETA, and Gemini support. Public deployment and hosted end-to-end testing are still pending. Route batching and surge-aware dispatch are not implemented.

## AI usage log

ChatGPT supplied guidance and drafts; Skydive edited files and ran local tests under the user's direction. Gemini selects a support tool when configured; order facts come from PostgreSQL and Redis.

See [ARCHITECTURE.md](ARCHITECTURE.md) for the system design, data model, concurrency strategy and trade-offs.

## Rate limits

Requests to `/api/eval` are limited to 60 per minute and `/api/support` to 30 per minute per client address. Exceeding a limit returns HTTP 429 with a retry header. Other routes are not covered by these limits.

Counters are in memory and per process. For a multi-instance or reverse-proxy deployment, configure trusted client addresses and a shared store before relying on these limits.