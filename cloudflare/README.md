# Backend on Cloudflare Containers (api.miqdamcar.live)

`wrangler.jsonc` runs the backend's own `../Dockerfile` on Cloudflare
Containers. `src/index.ts` is a small Worker that forwards every request
(Socket.IO WebSockets included) to one container instance.

Needs the **Workers Paid** plan on the Cloudflare account (Containers are
not on the free plan) and a running Docker engine to build the image
(`colima start`).

## Deploy

```sh
cd cloudflare
npm ci
npx wrangler deploy
```

Deploy from a clean checkout: the image is built from the working tree.
`.dockerignore` keeps `.env` and `firebase-service-account.json` out of it.

## Settings

Secrets are kept on the Worker and passed to the container's `process.env`:
`MONGO_URI`, `JWT_SECRET`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`,
`FIREBASE_SERVICE_ACCOUNT_JSON`, and optionally `AI_API_KEY`, `AI_BASE_URL`,
`AI_MODEL`.

```sh
npx wrangler secret put AI_API_KEY
```

A new secret reaches the container the next time it starts (it sleeps after
an idle hour) or after the next deploy.

## Logs

```sh
npx wrangler tail
```
