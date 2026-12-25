# Tomato Live

Tomato Live is a backend for food delivery. It handles orders and payments, finds available riders near a restaurant when food is ready, and lets customers track their deliveries with an estimated arrival time.

I used Node.js and Express for the API, PostgreSQL for order and payment data, and Redis for rider locations. The dispatch worker runs in the background, separately from HTTP requests.

## Live deployment

- API: https://65.2.12.184
- Swagger documentation: https://65.2.12.184/docs
- Health check: https://65.2.12.184/health

The application runs on an AWS EC2 instance in Mumbai using Docker Compose. Caddy handles HTTPS with a publicly trusted certificate and is configured for automatic certificate renewal. PostgreSQL and Redis are not exposed to the internet.

## Local setup

Requirements: Node.js 22, npm, Docker and Docker Compose.

Clone the repository and install the dependencies:

```bash
git clone https://github.com/cjsai001/tomato-live.git
cd tomato-live
npm ci
```

Copy `.env.example` to `.env` and configure the environment variables:

| Variable | Purpose |
| --- | --- |
| DB_PASSWORD | PostgreSQL password |
| JWT_SECRET | Secret used to sign authentication tokens |
| WEBHOOK_SECRET | Mock payment provider's signing secret |
| GEMINI_API_KEY | Gemini API key for AI support |
| GEMINI_MODEL | Model used for support tool calling |
| ENABLE_EVAL | Enables synthetic evaluation actors |
| TRUST_PROXY | Enable only behind a trusted reverse proxy |

Keep actual secrets in `.env`, not in GitHub. For local integration tests, enable `ENABLE_EVAL=true` and use the mock payment secret supplied by the evaluator.

Start PostgreSQL and Redis, followed by the API:

```bash
docker compose up -d
npm start
```

Alternatively, start the entire stack in Docker:

```bash
docker compose --profile deploy up -d --build
```

The API creates the required database tables automatically during startup. Once the application is running, open:

- http://localhost:3000/health
- http://localhost:3000/docs
- http://localhost:3000/openapi.json

## Test identities

In evaluation mode, call `POST /api/eval/actors` with the following request body:

```json
{
  "riders": 2,
  "restaurants": 1,
  "customers": 1,
  "near": {"lat": 13.08, "lng": 80.27},
  "rider_capacity": 2
}
```

The response contains IDs and JWT tokens for the generated actors. Use the appropriate token in the `Authorization: Bearer <token>` header, or enter it in Swagger's Authorize dialog.

These are synthetic identities for testing. Admin identities are created through trusted database access, not through the public evaluation endpoint. No permanent test credentials or signing secrets are stored in the repository.

## How an order works

1. A customer creates an order with an `Idempotency-Key` header, the restaurant ID, total amount, pickup and delivery coordinates.
2. A signed mock payment webhook marks the order as paid.
3. The restaurant accepts the order and marks it READY after preparation.
4. The background worker searches for nearby online riders with available capacity.
5. The selected rider receives an offer and has 30 seconds to accept it. Expired offers are reassigned.
6. The assigned rider updates the order to PICKED_UP and DELIVERED.
7. The customer follows the order through an authenticated SSE stream or asks the support API about its current status.

## API endpoints

| Method | Endpoint | Purpose |
| --- | --- | --- |
| POST | `/api/orders` | Create an order |
| GET | `/api/orders/:id` | Get order details |
| POST | `/api/orders/:id/status` | Update order status |
| POST | `/api/riders/:id/location` | Update rider location |
| GET | `/api/riders/:id/offers` | Get active rider offers |
| POST | `/api/riders/:id/offers/:offerId/accept` | Accept an offer |
| GET | `/api/orders/:id/track` | Live tracking using SSE |
| POST | `/api/payments/webhook` | Process signed mock payments |
| POST | `/api/support/ask` | Ask about an order or delay |
| POST | `/api/eval/actors` | Generate evaluation actors |

The full request and response formats are available in Swagger at `/docs`.

## Testing

Start the API in one terminal. In another terminal, run:

```bash
npm test
node test-extra.js
node simulator.js
```

Use a disposable database for local tests because the tests create synthetic orders. The full integration suite requires evaluation mode and a working Gemini API key. `test-extra.js` also needs access to the same local PostgreSQL database and JWT secret as the API, since it creates a temporary admin identity. It waits at least 61 seconds to verify rider offline detection.

The simulator defaults to 200 orders and 100 moving riders. The `ORDERS`, `RIDERS` and `BASE_URL` environment variables can be used to change the workload or test a deployed instance.

### Test results

| Environment | Orders | Riders | Time | Duplicate assignments | Capacity violations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local | 200 | 100 | 19.8s | 0 | 0 |
| Local | 300 | 100 | 39.9s | 0 | 0 |
| AWS HTTPS | 300 | 100 | 31.9s | 0 | 0 |

The integration tests passed both locally and against the public HTTPS endpoint. They cover order idempotency, access control, payment signatures, replay rejection, legal status transitions, dispatch, duplicate acceptance, rider capacity, offer expiry, SSE tracking and Gemini tool calling.

Additional local checks confirmed admin JWT access, AI delay classification, automatic exclusion of a rider after 60 seconds without a location ping, and consistent JSON responses for malformed requests and unknown endpoints.

A separate fresh-database test also confirmed that the application creates all five tables during startup.

These are measured results from the project simulator, not a claim about production traffic capacity.

## Rate limits

The evaluation endpoint accepts up to 60 requests per minute per client address. The support endpoint accepts up to 30. Exceeding these limits returns HTTP 429.

The counters are in memory because this deployment uses one API instance. For a multi-instance deployment, I would use a shared rate-limit store.

## What is implemented

- JWT authentication and role-based access
- Input validation and consistent JSON error responses
- Idempotent order creation and legal status transitions
- Nearby rider search and automatic offline detection through Redis TTL
- Durable dispatch queue, 30-second offer timeout and safe concurrent assignment
- Live tracking and estimated delivery time
- Signed mock payments and replay protection
- Gemini tool calling with a database-grounded fallback and delay classification
- Swagger, integration tests, simulator and Docker deployment

Route batching and surge-aware dispatch are not implemented. The current ETA is distance-based rather than traffic-aware. See [ARCHITECTURE.md](ARCHITECTURE.md) for the design decisions and trade-offs.

## AI usage log

I used ChatGPT for step-by-step guidance, initial code snippets, test scripts and debugging. Skydive assisted with file edits and local testing under my direction. I reviewed the project, checked the architecture, configured the AWS deployment and verified the hosted results.

At runtime, Gemini chooses a support tool based on the customer's question. The actual order status and delay information come from PostgreSQL and Redis, not from the model. If Gemini is unavailable, the API uses a deterministic fallback.