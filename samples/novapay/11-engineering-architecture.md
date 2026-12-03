# Engineering Architecture

## Services

The platform runs as stateless API services behind a load balancer, with PostgreSQL as the system of record and Redis for idempotency keys.

## Payments Pipeline

Collections arrive via the payment gateway, are written to an append-only ledger and are reconciled nightly against bank statements.

## Performance Budget

The p99 latency budget for public APIs is 499 ms. Webhooks are retried up to 5 times with exponential backoff.

## Rate Limits

Each API key is limited to 600 requests per minute.
