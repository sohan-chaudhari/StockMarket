# Architecture & Horizontal Scaling

## 1. System Context

```
┌──────────┐     ┌──────────┐     ┌────────────────┐     ┌──────────┐
│  Browser  │────▶│  Nginx   │────▶│   Gunicorn     │────▶│ Postgres │
│  (React)  │     │ (HTTPS)  │     │  (gevent)      │     │  (15)    │
└──────────┘     └──────────┘     │  Flask App      │     └──────────┘
                                  │                 │
                                  │  ┌───────────┐  │     ┌──────────┐
                                  │  │ SSE Stream│  │     │ AngelOne │
                                  │  │ (EventSrc)│  │────▶│   API    │
                                  │  └───────────┘  │     └──────────┘
                                  │                 │
                                  │  ┌───────────┐  │
                                  │  │ Scheduler │  │
                                  │  │(APSched.) │  │
                                  │  └───────────┘  │
                                  └────────────────┘
```

- **Frontend**: React 18 SPA served by Nginx as static files. Communicates with backend via `/api/*` REST + `/api/sse/*` EventSource.
- **Nginx**: TLS termination, static file serving, reverse proxy to Gunicorn.
- **Gunicorn**: WSGI server with gevent workers. Runs the Flask application.
- **Flask**: API routes, SSE endpoints, background scheduler (APScheduler), SignalEngine.
- **Postgres**: Single shared database. All persistence (signals, auth, positions, config).

---

## 2. Current Deployment (Single Instance)

```
User ──HTTPS──▶ Nginx :443 ──proxy──▶ Gunicorn :5001 ──▶ Postgres :5432
                  │                         │
                  ├─ static/ frontend/dist   ├─ gevent workers (2*CPU+1)
                  └─ SPA fallback            └─ preload_app=True
```

Managed by **Supervisor** with auto-restart. Deployed via `deploy/deploy.sh`.

**Single-instance limits:**
- Gunicorn workers = `2 * CPU + 1` (e.g., 5 on a 2-core machine)
- Postgres connection pool = fixed size (configurable)
- SSE connections = max 3 per IP (rate-limited at Flask level)
- Max concurrent users ≈ 50-100 on a 2-core box

---

## 3. Session & Auth Model

- **Stateless JWT** — no server-side sessions. JWT contains `user_id`, `email`, `exp`, `iat`, `jti`.
- **No sticky sessions required** for REST API — any instance can serve any request.
- Token blacklist stored in shared Postgres (`token_blacklist` table). Every authenticated request checks this table.
- JWT secret must be identical across all instances (set via `AUTH_JWT_SECRET_KEY` env var).

**Load balancer requirement:** `sticky_session: false` for REST traffic. `ip_hash` recommended for SSE.

---

## 3A. Runtime model (verified 2026-11-02)

* **Single stateful process.** `gunicorn workers=1`, `preload_app=False`,
  `worker_class=gthread`, `threads=32`. The engine thread, the AngelOne WS
  connection, the APScheduler and the SSE `threading.Event` all live in that one
  process — never raise `workers` (workers > 1 with `preload_app` leaves the
  engine in the master and every worker with a stale cache). SSE clients hold a
  request thread for the life of the stream, which is why the thread count is 32
  and not 4 (4 starved the API and produced `WORKER TIMEOUT` → SIGKILL on 12 of
  the 20 days before 2026-11-02).
* **Time.** The host and the Postgres session both run **UTC**; the exchange
  calendar is IST. `src/utils/clock.py` is the only clock: `now_utc()`,
  `now_ist()`, `to_utc()` (naive = host local, never a guessed exchange tz) and
  `age_secs()` (the only subtraction used for freshness). The DB pool pins
  `-c timezone=Asia/Kolkata` (`DB_TIMEZONE` override) so `AT TIME ZONE
  'Asia/Kolkata'` comparisons on naive `TIMESTAMP` columns mean what they say.
* **One market-data state.** `SymbolCache.chain_state` ∈
  `UNKNOWN | LIVE | DEGRADED | FROZEN | EXPIRED | CLOSED` (5 min / 15 min
  thresholds), maintained by `scripts/engine/chain_state.py`. New fills require
  `is_tradable()`; `/api/analytics/*` reports it via `provenance.state`; the
  paper engine refuses EXPIRED chains and enforces a 3-source fill-price
  consensus (chain + WS tick + optional quote, ≤2%).
* **Probes.** `/api/health` is liveness (200 unless cache/engine/db/broker is
  unavailable, with `basis = live|degraded|down`); `/api/ready` is the strict
  readiness probe (503 whenever anything, including the feed, is off).

## 4. SSE Scaling
SSE (Server-Sent Events) maintains a long-lived HTTP connection. This affects scaling:

| Approach | Pros | Cons |
|---|---|---|
| **ip_hash** (nginx) | Simple, no infra changes | Uneven distribution; single point of failure per IP |
| **Sticky sessions** (ALB cookie) | Even distribution | Couples client to instance |
| **Redis pub/sub** | Truly stateless; any instance can serve any SSE client | Requires Redis; extra latency; cross-instance fan-out |

**Current approach:** `ip_hash` via nginx upstream (de facto sticky per IP).

**Recommended for production:** Add Redis pub/sub. SSE connections handled by a dedicated worker pool. Events published to Redis channel, all workers subscribe and forward to their connected clients. This eliminates stickiness entirely.

---

## 5. Shared State

| Component | Shared? | Mechanism |
|---|---|---|
| User/auth data | Yes | Postgres (`users_auth`, `token_blacklist`, `login_attempts`, `audit_log`) |
| Signal data | Yes | Postgres (`signal_history`, `status_history`) |
| Position data | Yes | Postgres (`positions` table) |
| Config | Yes | YAML + env vars (identical copy per instance) |
| Circuit breaker state | **No** | Per-process (in-memory). Deliberate — each instance tracks its own failure rate against AngelOne. No cross-instance coordination needed. |
| SSE broadcast | **No** | Per-process. Each instance only knows its own connected clients. |
| Cache (lru/cooling) | **No** | Per-process in-memory. Acceptable for current scale. |

**Implication:** Adding instances scales read throughput linearly. Write-heavy operations (signal generation) are gated by AngelOne API rate limits, not app instances.

---

## 6. Load Balancer Options

### Nginx upstream (recommended for self-hosted)

```nginx
upstream options_backend {
    ip_hash;  # for SSE stickiness
    server app1:5001 max_fails=3 fail_timeout=30s;
    server app2:5001 max_fails=3 fail_timeout=30s;
    server app3:5001 max_fails=3 fail_timeout=30s;
}

server {
    listen 443 ssl;
    location /api/ {
        proxy_pass http://options_backend;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        # SSE support
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 86400s;
    }
}
```

### AWS ALB (for cloud deployments)

| Setting | Value |
|---|---|
| Target group protocol | HTTP :5001 |
| Stickiness | Enabled, duration 1d (for SSE) |
| Health check path | `/api/health` |
| Health check interval | 30s |
| Unhealthy threshold | 3 |
| SSL termination | At ALB (certificate via ACM) |

### HAProxy

```
backend options_backend
    balance hdr(Authorization)  # hash by auth token for SSE consistency
    server app1 app1:5001 check fall 3 rise 2
    server app2 app2:5001 check fall 3 rise 2
    server app3 app3:5001 check fall 3 rise 2
```

---

## 7. Observability at Scale

| Metric | Aggregation Strategy |
|---|---|
| `http_requests_total` | Sum across instances |
| `http_request_duration_seconds` | Histogram — average/percentile across instances |
| `sse_connections_active` | Sum across instances |
| `circuit_breaker_open` | Check per-instance; any OPEN = cluster degraded |
| `job_duration_seconds` | Per-instance; track gaps (indicates scheduling failures) |

**Prometheus**: Scrape each instance individually (`/api/metrics`). Use `prometheus.yml` with multiple targets.

**Logging**: Structured JSON to `logs/server.json`. Ship via Vector/Fluentd to ELK or Loki. The `request_id` field correlates logs across instances (client-generated UUID in `X-Request-Id` header).

---

## 8. Scaling Limits & Guidance

| Resource | 1 instance (2 CPU, 4 GB) | 3 instances (6 CPU, 12 GB total) |
|---|---|---|
| Concurrent users (REST) | ~100 | ~300 |
| SSE connections | ~50 | ~150 |
| AngelOne API throughput | Same (rate-limited by broker) | Same |
| Postgres connections | ~15 | ~35 |
| Signal generation latency | ~2-5s per cycle | ~2-5s per cycle |

**Vertical scaling** (bigger instance) helps until AngelOne rate limits become the bottleneck.

**Horizontal scaling** helps with:
- More concurrent users
- Higher SSE connection count
- Redundancy (N-1 failure tolerance)
- Zero-downtime deploys (rolling updates)

**When to scale:**
- CPU consistently > 70% on Gunicorn workers
- Postgres connection pool exhaustion
- SSE connection limits reached
- Request latency p95 > 500ms

---

## 9. Recommended Production Topology

```
                          ┌─────────────┐
                          │  Route 53   │
                          └──────┬──────┘
                                 │
                          ┌──────▼──────┐
                          │  AWS ALB    │
                          │  (SSL term) │
                          └──┬──┬──┬────┘
                             │  │  │
                    ┌────────┘  │  └────────┐
                    ▼           ▼           ▼
              ┌──────────┐ ┌──────────┐ ┌──────────┐
              │ App inst │ │ App inst │ │ App inst │
              │ :5001    │ │ :5001    │ │ :5001    │
              └────┬─────┘ └────┬─────┘ └────┬─────┘
                   │            │            │
                   └────────────┼────────────┘
                                ▼
                         ┌──────────────┐
                         │  Postgres    │
                         │  (RDS/Aurora)│
                         └──────────────┘

Future additions:
  - Redis (caching, SSE pub/sub, rate-limit storage)
  - Prometheus + Grafana (metrics)
  - Loki / ELK (log aggregation)
  - SQS / RabbitMQ (async job queue)
```
