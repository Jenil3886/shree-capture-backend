# Backend development guide

Use Node 24.24.0 as pinned in `.node-version`. Use `npm ci` for a clean installation. For local development, copy the required development settings from `.env.example` and point MongoDB at a disposable loopback replica set. The app uses MongoDB transactions, so use a replica set for integration tests.

## Add a module or endpoint

1. Put the route in the relevant `server/modules/<domain>` folder and register it with the existing app or workspace router. Check registration order, especially origin policy, route-specific parsers, authentication and the final error handler.
2. Define request validation next to the route or in the domain's validation module. Put business rules in the operation or service and Mongo queries in the domain repository when they warrant a separate file.
3. Set the existing authorization policy before loading or returning protected records. For delegated mutations, apply the existing scoped grant and recheck inside the transaction when required.
4. Reuse the typed collection definitions and startup index helper. Await index registration in sequence. Keep Mongo transaction logic and session ownership with the existing workflow.
5. Reuse logging, email, backup and storage adapters from `server/infrastructure`. Use NodeNext `.js` paths for internal TypeScript imports.

## Local verification

```sh
npm ci
npm run typecheck
npm run lint
npm run build
npm test
```

Use `IAM_TEST_MONGODB_URI` for the disposable main replica set. Set `STUDIO_TEST_ROOT` to the Studio repo, `STUDIO_TEST_CHROME` to the browser binary and build Studio with `VITE_API_BASE_URL=/api` for cross-app tests. Set `IAM_UI_DIST` for invitation UI coverage. A full local browser run may be more reliable with `NODE_ENV=test node --import tsx --import ./tests/localEnvironment.ts --test --test-concurrency=2 tests/*.test.ts`.

Set `COLD_START_TEST_MONGODB_URI` to a disposable replica set started with `enableTestCommands=1` for `tests/coldStartup.test.ts`. Set `SHREE_RESTORE_TEST_MONGODB_URI` to a second disposable loopback replica set using `mongodb://127.0.0.1:<port>/?directConnection=true` for the restore rehearsal. The restore fixture uses a newly named database and its own files. The dedicated HTTPS browser flow is described in [Authentication architecture](AUTHENTICATION-ARCHITECTURE.md). Do not use staging or production data for those checks.

## Full integration verification

Run the full suite with a clean Studio build and controlled concurrency. The optional client/enquiry pilot uses a fresh replica set named `shree3b` bound to loopback port 37976. Start it with `enableTestCommands=1`, set `SHREE_PHASE3B_SYNTHETIC=yes` and keep it separate from the main and restore fixtures. The pilot's rollback and failure injection are test-only.

For the HTTPS browser suite, use the documented fixture TLS certificate and an `AUTH_TEST_FRONTENDS` directory with the clean `studio` and `portfolio` builds. Use a loopback MongoDB replica set and set `STUDIO_TEST_ROOT` so the script can resolve Playwright. The outage test exercises a connectivity probe, which locks the mounted workspace and preserves its draft. Explicit authorization invalidation clears private state. The separate cross-tab logout and expiry checks still require the session endpoint to return 401.
