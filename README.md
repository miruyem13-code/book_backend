# Kitobxona API

[![CI](https://github.com/miruyem13-code/book_backend/actions/workflows/ci.yml/badge.svg?branch=ci-dars)](https://github.com/miruyem13-code/book_backend/actions/workflows/ci.yml?query=branch%3Aci-dars)

Versioned REST API for the separately deployed Kitobxona React client. The service uses Express 5, PostgreSQL, Prisma, Zod, JWT access tokens, rotating opaque refresh tokens, and private S3-compatible media storage.

## Requirements

- Node.js 20 or newer
- PostgreSQL 15 or newer
- A private S3-compatible bucket for media uploads
- SMTP credentials to enable account verification and password reset

Payments are not implemented because no payment provider has been selected. Redis is not required for a single API instance; the built-in rate limiter uses in-memory counters and must be replaced with a shared store before horizontally scaling.

## Local setup

From `backend\`:

```powershell
npm install
Copy-Item .env.example .env
```

Set `DATABASE_URL` to a PostgreSQL database and generate a random value of at least 32 characters for `JWT_ACCESS_SECRET`. Refresh tokens are opaque, randomly generated, rotated, and stored only as SHA-256 digests. Configure the private bucket and SMTP values before using uploads or email-based authentication.

Then run:

```powershell
npm run db:generate
npm run db:migrate
npm run db:seed
npm run dev
```

The API listens on port `4000` by default. Liveness and readiness checks are at `/health/live` and `/health/ready`. Readiness checks PostgreSQL connectivity.

The seed creates only the `USER` and `ADMIN` roles and the `FREE` and `PREMIUM` entitlement definitions. It does not create fictitious users, books, or media. Assign the first administrator directly through a controlled database operation; never expose an unauthenticated admin bootstrap endpoint.

## Authentication

- `POST /api/v1/auth/register` creates an unverified account and sends a single-use email verification link.
- `POST /api/v1/auth/verify-email` verifies the account.
- `POST /api/v1/auth/login` returns a short-lived access JWT and sets a rotating refresh token in an HttpOnly, SameSite=Strict cookie.
- `POST /api/v1/auth/refresh` rotates the refresh token. Reuse of a revoked token is rejected.
- `POST /api/v1/auth/logout` revokes the refresh token.
- Password reset tokens are single-use, hashed at rest, and expire after one hour.

SMTP is deliberately required for registration, verification resends, and password resets. When it is not configured, those endpoints return an explicit `503 EMAIL_NOT_CONFIGURED`; tokens are never returned in API responses or logs.

Send access tokens using `Authorization: Bearer <accessToken>`. Access tokens are verified with HS256, issuer and audience checks. Protected requests re-check user activity and role in PostgreSQL. Refresh cookies are scoped to `/api/v1/auth`.

## Media and content safety

Uploads use an admin-only presigned `PUT` flow:

1. `POST /api/v1/admin/uploads/presign` validates media kind, MIME type, filename, and size and creates a pending asset record.
2. The authorized administrator uploads directly to private object storage using the returned URL and required `Content-Type`.
3. `POST /api/v1/admin/uploads/{assetId}/complete` checks the stored size, MIME type, and file signature.
4. `POST /api/v1/admin/assets/{assetId}/review` records an explicit administrator review before the asset can be linked to published content.

Supported cover formats are JPEG, PNG, and WebP; ebook formats are EPUB and PDF; audio formats are MP3, MP4/M4A, AAC, OGG, and WAV. The size ceilings are 5 MiB for covers, 250 MiB for ebooks, and 1 GiB for audio. Media never enters PostgreSQL. User-facing audio and ebook URLs are short-lived and entitlement-checked.

The upload completion check validates metadata and leading file signatures. It is not a malware scanner, EPUB sanitizer, or full media decoder. Production operators must perform those checks as part of the recorded asset-review process before approving untrusted uploads. No scanner, mail provider, object store, or payment provider is represented as configured by this repository.

Chapter text is stored as plain text with SHA-256 checksums and monotonically increasing content versions. Vocabulary mappings use UTF-16 string offsets and must match the exact stored text slice; a chapter edit increments the version so stale mappings stop being returned. Word translations and definitions are separately localized; absent dictionary fields are returned as `null`, never generated.

Reading and listening positions are user-scoped and write-throttled to five seconds unless the client explicitly sets `force`. Study sessions are idempotent by `(userId, clientEventId)` and bounded to one hour per event. Sentence/audio synchronization is optional and is returned only when administrators have supplied timing data.

## API documentation

The OpenAPI 3.1 specification is available at:

```text
GET /api/v1/openapi.json
```

All list endpoints accept `page` (1-based) and `limit` (1–100) and return:

```json
{
  "data": [],
  "meta": { "page": 1, "limit": 20, "total": 0, "totalPages": 0 }
}
```

Errors use `{ "error": { "code": "...", "message": "...", "details": [] } }`. Internal stack traces and database messages are not returned to clients.

The versioned API includes `/auth`, `/users`, `/books`, `/authors`, `/categories`, `/chapters`, `/audio`, `/vocabulary`, `/bookmarks`, `/highlights`, `/notes`, `/progress`, `/favorites`, `/reviews`, `/plans`, and `/admin`.

## Security and deployment

- Terminate TLS at a trusted reverse proxy and set production `NODE_ENV=production`.
- Use separate, high-entropy JWT secrets and rotate them through the deployment secret manager.
- Restrict `CORS_ORIGINS` to the actual frontend origins; credentialed wildcard CORS is not permitted.
- Keep S3 ACLs private and configure bucket CORS for only the frontend origins and required PUT headers.
- Grant the API only the bucket actions it needs. Keep SMTP and S3 credentials in a secret manager.
- Apply migrations with `npm run db:deploy` during deployment. Do not run development migrations from application startup.
- Run one API instance per in-memory rate-limit domain, or use a shared Redis-backed express-rate-limit store before running multiple replicas.
- Configure PostgreSQL backups, connection limits, object lifecycle policies, monitoring, and alerting in the hosting environment.
- Payment checkout and automated malware/content scanning require separately selected and configured providers.

## Tests and checks

```powershell
npm test
npm run db:generate
npm run db:deploy
```

Route, authorization, validation, and file-signature tests run without external services. PostgreSQL constraint tests run only when `DATABASE_URL` points to a dedicated test database. Migrations cannot be applied without a reachable PostgreSQL instance.
