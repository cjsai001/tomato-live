# Tomato Live Architecture

## System overview

Tomato Live is a modular Node.js backend. Express handles HTTP requests, PostgreSQL stores durable order state, and Redis handles rider location updates. A background dispatcher processes ready orders independently of HTTP requests.

```mermaid
flowchart TD
C[Customer] -->|orders and tracking| API[Express API]
R[Restaurant] -->|status updates| API
D[Rider] -->|location and offers| API
P[Payment provider] -->|signed webhook| API
API -->|order state and jobs| DB[(PostgreSQL)]
API -->|location pings| GEO[(Redis locations)]
DB -->|ready jobs| W[Dispatch worker]
W -->|nearby riders| GEO
W -->|offers and assignments| DB
API --> T[Tracking: SSE and ETA]
T --> DB
T --> GEO
API --> S[Support service]
S --> G[Gemini tool selection]
S -->|order facts| DB
```
A customer places an order through the backend. PostgreSQL stores the order; Redis keeps recent rider locations.
A background worker finds a nearby rider and handles offers and retries. Customers can follow delivery updates, and support uses Gemini tools to answer order questions.

## Data model

| Table | Purpose |
| --- | --- |
| actors | Customer, restaurant, rider and admin identities. Riders have a capacity. |
| orders | Order state, payment flag, customer, restaurant, assigned rider and coordinates. |
| offers | Pending, accepted, expired or cancelled rider offers with expiration time. |
| payment_events | Unique webhook event IDs for replay protection. |
| dispatch_jobs | Durable queue of orders needing dispatch and their next attempt time. |

Redis stores `riders:geo` for nearby-rider queries and `rider:location:<id>` for the latest location. The location key expires after 60 seconds.

## Order lifecycle

PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED. Orders can be cancelled before pickup by an authorized customer, restaurant or admin. ACCEPTED requires a successful signed payment. READY and its dispatch job are written in the same transaction.

## Concurrency and dispatch

The worker processes due jobs with `FOR UPDATE SKIP LOCKED`. It searches riders within 5 km in distance order, skips offline riders, and checks assigned orders plus active offers against rider capacity. A unique partial index allows only one pending offer per order.

An offer is valid for 30 seconds. The accept endpoint locks the order and rider rows in a database transaction, verifies capacity and expiration, and commits the accepted offer and assignment together. A duplicate or late acceptance is rejected. When an offer expires, the worker tries a different available rider.

## Live tracking

A customer uses an authenticated SSE stream. The server reads order and Redis location state every second and emits changed snapshots, including an estimated ETA. ETA uses Haversine distance, a 1.3 road-distance factor and an average speed of 25 km/h. It is an estimate, not a traffic-based routing service.

## Payment and support

Payment signatures use HMAC-SHA256 over the timestamp and raw request body. The handler validates the amount, rejects replayed events and updates the payment flag transactionally. The support endpoint uses Gemini function calling to choose status or delay intent, then reads authorized order facts locally. A deterministic fallback works if the model is unavailable. The model does not receive database records.

## Trade-offs and next improvements

- A PostgreSQL queue avoids a separate message broker and keeps READY and enqueue atomic, but production workloads may benefit from dedicated queue infrastructure.
- SSE polling is simple and reliable for the demo; Redis pub/sub and shared subscriptions could reduce database reads at higher concurrency.
- Redis location keys expire, while old GEO members remain until cleaned up. Dispatch filters out expired location keys.
- The evaluation endpoint is flag-controlled and only intended for synthetic actors.
- ETA does not include traffic, weather, restaurant prep-time prediction or routing APIs.
- Payment is a signed mock integration, not real money movement.

## Local verification

Integration checks covered idempotency, roles, payment replay, state transitions, dispatch capacity, 30-second timeout, duplicate acceptance, SSE and Gemini tool calls. The local simulator delivered 200 orders with 100 moving riders in 19.8 seconds, and 300 orders with 100 riders in 39.9 seconds, without duplicate assignments or capacity violations. These are local results, not production benchmarks.