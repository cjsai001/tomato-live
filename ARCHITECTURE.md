# Tomato Live Architecture

## Overview

I kept Tomato Live as a single deployable backend with separate modules for orders, payments, dispatch, tracking and support. Express receives API requests, PostgreSQL stores durable application data, and Redis handles frequent rider location updates.

Rider selection runs in a background worker so an order status request does not have to wait for dispatch to finish.

```mermaid
flowchart TD
    C[Customer] -->|HTTPS| PROXY[Caddy]
    R[Restaurant] -->|HTTPS| PROXY
    D[Rider] -->|HTTPS| PROXY
    P[Mock payment provider] -->|Signed webhook| PROXY
    PROXY --> API[Express API]
    API -->|Orders and jobs| DB[(PostgreSQL)]
    API -->|Location pings| GEO[(Redis)]
    DB -->|Ready jobs| W[Dispatch worker]
    W -->|Nearby rider search| GEO
    W -->|Offers and assignments| DB
    API --> T[SSE tracking and ETA]
    T --> DB
    T --> GEO
    API --> S[Support service]
    S --> G[Gemini tool selection]
    S --> DB
    S --> GEO
```

## Data storage

PostgreSQL stores the data that must survive an application restart. Rider locations change frequently, so keeping them in Redis avoids a database write for every location ping.

| Table | What it stores |
| --- | --- |
| actors | Customer, restaurant, rider and admin identities, including rider capacity |
| orders | Order status, payment flag, restaurant, customer, rider and delivery coordinates |
| offers | Rider offers, their status and expiration time |
| payment_events | Unique payment event IDs used to detect replays |
| dispatch_jobs | Orders waiting for a rider and their next dispatch attempt |

Redis uses `riders:geo` to search for nearby riders and `rider:location:<id>` to store the latest coordinates. The location key has a 60-second TTL, so a rider who stops sending updates is no longer considered online.

## Order lifecycle

```mermaid
stateDiagram-v2
    [*] --> PLACED
    PLACED --> ACCEPTED: Payment successful
    ACCEPTED --> READY
    READY --> PICKED_UP: Assigned rider collects order
    PICKED_UP --> DELIVERED
    PLACED --> CANCELLED
    ACCEPTED --> CANCELLED
    READY --> CANCELLED
```

An order first enters PLACED. A restaurant cannot accept it until payment has succeeded. Once the restaurant marks the order READY, the API writes a dispatch job in the same database transaction. This avoids a situation where an order becomes ready but its dispatch job is lost.

Cancellation is allowed before pickup by the authorized customer, restaurant or admin. After pickup, the order can only move to DELIVERED.

## Dispatch and concurrency

The worker reads due jobs using PostgreSQL's `FOR UPDATE SKIP LOCKED`. It searches for riders within 5 km, starting with the nearest, and skips riders who are offline, already at capacity or have recently missed an offer for that order.

Pending offers count toward rider capacity. A partial unique index also prevents more than one pending offer for the same order.

When a rider accepts an offer, the API locks the order row and the rider row. It checks that the order is still available, the offer has not expired, and the rider has enough capacity. The offer and order assignment are updated together in one transaction.

I chose this approach because checking capacity only in application code would not be enough when two requests arrive at the same time. Database locks make the check and assignment safe under concurrent requests.

An offer expires after 30 seconds. The worker then looks for another rider. A late or duplicate acceptance is rejected, even if the rider still has the old offer ID.

## Live tracking and ETA

The tracking endpoint uses Server-Sent Events (SSE). After checking that the customer owns the order, it keeps an HTTP connection open and sends an updated snapshot whenever the status, rider location or ETA changes.

ETA is calculated using Haversine distance, a road-distance factor of 1.3 and an estimated rider speed of 25 km/h. Before pickup, it considers the route to the restaurant and the delivery location. After pickup, it considers the remaining delivery distance.

The estimate is intentionally simple. It does not take real traffic or road conditions into account.

## Payments

The payment endpoint verifies an HMAC-SHA256 signature calculated over the timestamp and original request body. It checks the timestamp, order and amount before accepting the event.

The payment event ID is unique in PostgreSQL. Saving the event and marking the order paid happen within one transaction, so replayed requests cannot process the payment twice.

## AI support

The support API first checks the customer's access to the requested order. Gemini function calling selects whether the question is about order status or a possible delay.

The backend reads the required facts from PostgreSQL and Redis and generates a grounded response. The model does not receive database records or decide the order's actual status. If the model is unavailable, the endpoint uses a deterministic fallback.

## Deployment

The application is deployed on a single AWS EC2 instance using Docker Compose:

- API container runs Express and the dispatch worker.
- PostgreSQL container stores application data on a persistent volume.
- Redis container stores live rider locations.
- Caddy runs as a system service and forwards HTTPS traffic to the API on port 3000.

PostgreSQL, Redis and the API container's direct port are bound to localhost. Only HTTP and HTTPS are exposed publicly, with SSH access restricted to an authorized IP address.

The public link uses an Elastic IP and a publicly trusted HTTPS certificate. Caddy is configured to renew the certificate automatically. The containers use restart policies so the stack can recover when the Docker service restarts.

The health endpoint checks both PostgreSQL and Redis instead of returning a static success message.

## Limitations and improvements

- PostgreSQL queueing keeps order updates and job creation atomic. For a larger deployment, I would consider a dedicated queue system.
- SSE currently polls the order state every second. Redis pub/sub could reduce repeated database queries as the number of simultaneous tracking connections grows.
- Expired rider location keys are filtered out, but old GEO entries still need periodic cleanup.
- The current rate limits are in memory and apply to one process. A shared Redis store would be better for multiple API instances.
- ETA is distance-based, rather than using traffic and route data.
- Route batching and surge-aware assignment are not implemented.
- Payments are mocked; the application does not process real money.

## Verification

The integration suite was tested locally, against a fresh database, inside Docker and against the deployed HTTPS endpoint. It covers authorization, idempotency, payment replay, order transitions, rider capacity, offer expiry, concurrent acceptance, live tracking and AI support.

| Environment | Orders | Riders | Elapsed time | Duplicate assignments | Capacity violations |
| --- | ---: | ---: | ---: | ---: | ---: |
| Local | 200 | 100 | 19.8s | 0 | 0 |
| Local | 300 | 100 | 39.9s | 0 | 0 |
| Deployed HTTPS | 300 | 100 | 31.9s | 0 | 0 |

The hosted test was run against the public URL from outside the EC2 instance. These results describe the tested workload, not a production-scale performance guarantee.