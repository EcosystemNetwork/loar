# Troubleshooting

## Dependency Issues

### "Cannot find module" errors after install

```bash
# Always install from root (not from app directories)
pnpm install

# If that fails, clean and reinstall
rm -rf node_modules apps/*/node_modules packages/*/node_modules
pnpm install
```

### pnpm version mismatch

The project requires pnpm 9.15.0. If you see lockfile or dependency resolution errors:

```bash
corepack enable
corepack prepare pnpm@9.15.0 --activate
pnpm --version  # should print 9.15.0
```

## Port Conflicts

### "EADDRINUSE: address already in use"

Kill the process occupying the port:

```bash
# Server (port 3000)
lsof -ti:3000 | xargs kill -9

# Web (port 3001)
lsof -ti:3001 | xargs kill -9
```

## Firebase Errors

> **Note:** LOAR does not use Firebase Auth. Firebase is used for Firestore (data storage).

### Server crashes: "Cannot read properties of undefined (reading 'getFirestore')"

The `FIREBASE_SERVICE_ACCOUNT` env var is missing or contains invalid JSON. Verify:

```bash
# Test that the JSON parses correctly
node -e "JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)"
```

Or use a file path instead: set `FIREBASE_SERVICE_ACCOUNT_PATH=./firebase-service-account.json`.

### "PERMISSION_DENIED: Missing or insufficient permissions"

Your Firestore security rules are rejecting the request. For development, go to Firebase Console > Firestore > Rules and set:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /{document=**} {
      allow read, write: if true;
    }
  }
}
```

**Warning:** Only use permissive rules in development. Lock them down for production.

## tRPC / API Errors

### "Failed to fetch" in the web app

The server is not running or the URL is wrong. Check:

1. Is the server running? `make dev-server`
2. Does `VITE_SERVER_URL` match the server URL exactly? (e.g., `http://localhost:3000`)
3. No trailing slash in the URL.

### "UNAUTHORIZED" error

Your session has expired. Sign in again.

### CORS errors in browser console

`CORS_ORIGIN` in `.env` must exactly match the web app URL:

- Correct: `CORS_ORIGIN=http://localhost:3001`
- Wrong: `CORS_ORIGIN=http://localhost:3001/` (trailing slash)
- Wrong: `CORS_ORIGIN=localhost:3001` (missing protocol)

## Docker

### Docker build fails

Ensure `pnpm-lock.yaml` is committed. Dockerfiles use `--frozen-lockfile` which requires the lockfile to be present.

```bash
git add pnpm-lock.yaml
```

### Container can't reach host services

Inside Docker containers, use `host.docker.internal` instead of `localhost` to reach services running on the host machine.

### Docker compose environment

The `docker-compose.yml` uses `env_file: ./.env` for the server. The web app bakes env vars at build time (Vite). To update web env vars, rebuild:

```bash
docker compose build app-web
docker compose up -d app-web
```

## Common "Quick Fixes"

| Problem              | Fix                                                     |
| -------------------- | ------------------------------------------------------- |
| Everything is broken | `rm -rf node_modules && pnpm install`                   |
| Server won't start   | Check `.env` has `FIREBASE_SERVICE_ACCOUNT`             |
| Web shows blank page | Check browser console, verify `VITE_` vars in `.env`    |
| tRPC errors          | Verify server is running + `VITE_SERVER_URL` is correct |
| "Module not found"   | Run `pnpm install` from root                            |
| Stale types          | Run `make check-types` to see current state             |
