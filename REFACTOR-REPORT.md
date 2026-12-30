# Backend refactor report

Branch `refactor/code-structure` starts at `9f1a5f4557d17258d24a68676036e4554edfb4ad`.

## What moved

The flat server tree became domain modules, database initialization, middleware and infrastructure. The [path map](FOLDER-STRUCTURE.md) covers every original server source file, including the original locations used by test and operator scripts.

| Original file | Main replacement | Extracted responsibilities |
| --- | --- | --- |
| `app.ts` · 609 lines | `server/app.ts` · 488 lines | Health routes, API origin policy, API body parsing and HTTP error middleware |
| `workspaceRecords.ts` · 1,956 | `modules/workspace/workspaceRecords.ts` · 280 | Workspace persistence and command commits, document routes, activity audit, dashboard, reports and IAM team routes |
| `database.ts` · 360 | `database/database.ts` · 166 | Sequential Studio indexes, account initialization and public photo serialization |
| `workspaceCommands.ts` · 1,117 | `modules/workspace/workspaceCommands.ts` · 794 | Command schema and types, actor-scoped views and shared error |
| `billing.ts` · 1,387 | `modules/billing/billing.ts` · 612 | Validation, posting and allocation, amount checks and financial projection |
| `editing.ts` · 1,546 | `modules/editing/editing.ts` · 1,022 | Validation, editing records, linked job construction and response projections |
| `iamRecords.ts` · 973 | `modules/iam/iamRecords.ts` · 336 | Permission inventory and grant validation |
| `quotationService.ts` · 1,508 | `modules/quotations/quotationService.ts` · 1,360 | Collection access and index definitions |
| `structuredEstimateRoutes.ts` · 1,462 | `modules/estimates/structuredEstimateRoutes.ts` · 1,269 | Collection access, startup indexes and request schemas |

Assignment scheduling and validation, team roster and portraits, and booking operations validation also have dedicated files. Email delivery, logging, health, backup, document artifacts and storage are separate from domain routes. The standalone HTTPS test harness now resolves the named Studio repo or `STUDIO_TEST_ROOT`. The pilot subprocess imports the relocated module. Existing test assertions retain their expectations.

## Behavior and maintenance

Route registration stays in its original sequence, including probes, parsers, auth gates and the terminal error handler. Workspace commit and IAM account writes preserve their transaction order, conditional updates, session rechecks and replay receipts. Existing index registration stays sequential. Source and compiled builds resolve storage, backup scripts, fonts and logging metadata at the same locations as staging. The refactor adds no migrations, schema edits or dependency updates.

The runtime import graph review found a pre-existing static cycle between the workspace commands and structured estimate modules. Extracting the common error made the dependency one-way. The final static runtime graph has no cycles.

## Verification

- Staging typecheck, ESLint and production build passed. The parallel staging regression run recorded 144 passes, 11 failures, two cancellations and one optional skip under heavy browser and database contention. Its isolated cold-start rerun passed.
- Refactored typecheck, ESLint, production build and clean lockfile installation passed. The first end-to-end run recorded 158 passes with the optional synthetic pilot disabled. The repaired pilot subprocess path and optional tests passed in their own run on the failpoint-enabled loopback replica set.
- Baseline and latest refactor cold-start rehearsals each completed 20 starts with a two-connection pool. Both maintained peak index concurrency of one and zero checkout failures. Median startup was 3,583 ms and 3,602 ms, respectively.
- The final lifecycle rehearsal passed encrypted backup and isolated restore against a second local replica set. The restored application opened the original issued PDF from the archive.
- The database command sample made 42 commands per fresh application start before and after, including 31 index commands. In five starts per build, median application assembly measured 1,311 ms and 1,531 ms. Median heap change was 5.09 MB and 4.92 MB. Samples shared the local test host and are sensitive to concurrent load. The exact command breakdown and samples are in database startup measurements in the local workspace (`output/code-structure-refactor/database-startup.json`).
- Git whitespace checks passed. The final static runtime dependency graph contains zero cycles.

The latest backend run passed 158 of 159 cases. The sole failure was the old path to the pilot in an embedded subprocess import. The corrected pilot suite passed 2 of 2, covering the remaining case. The integrated IAM authorization, permission editor and restricted navigation, health and readiness, offline recovery, and document regression checks passed in the complete run.

## Remaining technical debt

Sample-package publication, the team-payments ledger, quotation orchestration, the native booking workflow and the larger client query modules still combine several coupled operations. Those paths retain their functional boundaries instead of taking on new transaction or repository abstractions during this refactor. Larger split files are listed here so a later pass can prioritize them by responsibility and coverage.

At the end of Phase 1, the standalone HTTPS script still expected the older outage copy. Phase 2 records the corrected assertions below.

## Phase 1 Git checkpoint

At the Phase 1 checkpoint, `git status --porcelain=v1 --untracked-files=all` reported 47 modified tracked files, 79 deleted tracked paths, and 122 untracked files. Moves appear as deleted and untracked paths in this unstaged working tree. The branch tip, local staging, and fetched origin/staging all pointed to `9f1a5f4557d17258d24a68676036e4554edfb4ad`. The index was clean at that checkpoint.

## Phase 2 architecture cleanup

Quotation rendering leases and PDF recovery moved into the artifact worker. Rate-card routes register separately while preserving their position in the estimate authorization and write-receipt pipeline. Public package reads and PDFs now have their own router. Publication readiness has an explicit module. Editing mutations and permissions, team ledger posting and projections, estimate commands, booking equipment, and client query and account projections have separate owners. The local readiness script now points at its relocated compiled module.

The standalone HTTPS test now verifies the connection state and current heading for service unavailability, closed ingress and expired sessions. Its connectivity probe preserves the mounted draft behind a hidden, inert workspace. Explicit authorization invalidation still clears private state. The test retains assertions for one session request under a long `Retry-After`, safe deep links, secure and HttpOnly cookies, cross-origin rejection, authenticated backup access, cross-tab logout, expiry, recovery and invitation scope.

### Remaining substantial backend files

| File | Why the remaining code belongs together |
| --- | --- |
| `samplePackageRoutes.ts` | Staff publication, revision, replay and archival actions share package state and transaction checks. |
| `quotationService.ts` | Issue, share, challenge, acceptance and revocation depend on one lifecycle, document identity, and transaction policy. |
| `structuredEstimateRoutes.ts` | Draft recovery, catalogue access and version writes share author scope and replay handling. |
| `bookingOperations.ts` | Confirmation, payment, schedule, equipment holds and cancellation share a transaction and operation receipt. |
| `clientEnquiryPilot.ts` | Copy, catch-up, replay and rollback share cutover state. |
| `samplePackageView.ts` | Public projections and generated PDFs use the same publication snapshot and wording. |
| `teamMembers.ts` | Member edits and account linkage use consistent authorization and profile state. |
| `sales.ts` | Sales summaries share a scoped view of legacy commercial records. |
| `assignments.ts` | Assignment mutation, reservation checks and accepted coverage depend on one schedule state. |
| `workspaceAuth.ts` | The cookie, workspace session, and session stream share invalidation rules. |
| `backupManagement.ts` | Inventory, verification, retention and download rely on the same evidence and filesystem rules. |
| `packageTransfer.ts` | Preview, export and import share a compatibility contract and dependency validation. |
| `clients.ts` | Client directories and detail routes still coordinate record scopes and snapshot queries. |
| `quotationView.ts` | Print and preview templates share the same document sections and formatting. |
| `workspaceAccess.ts` | Bootstrap, password reset and account recovery follow one-time link rules. |
| `operations.ts` | Dashboard and operations projections reuse one scoped workspace vocabulary. |
| `workspaceTeamRoutes.ts` | Team role, invitation, status and session changes apply the same ownership checks. |
| `billing.ts` | Route-level scope, replay, payment writes and reporting reuse the same command boundary. |
| `iamRoles.ts` | Role editing, impact review, approval and session invalidation share policy revision checks. |
| `editing.ts` | Route orchestration handles one scoped editing job and delegates the mutation and permission rules. |
| `workspaceCommit.ts` | Revision, receipt, document numbering, audit and persistence share the same atomic commit. |
| `structuredEstimate.ts` | Schema definitions and calculations enforce one estimate contract. |
| `permissionInventory.ts` | The inventory is a single declarative policy catalogue. |
| `teamPayPosting.ts` | Earnings, corrections and settlements share posting order and ledger sequence. |

### Phase 2 verification

The isolated clean checkout passed npm installation, TypeScript, ESLint, and production build. All 159 backend regressions passed with zero skips or cancellations, including the synthetic client/enquiry pilot, IAM V2, 20 cold starts, and encrypted backup and restore. The standalone HTTPS suite passed against the final Studio build. Local readiness returned its report from a disposable fixture. The static import audit resolved all 816 checked references, including the relocated readiness script and literal subprocess imports. The runtime graph has zero cycles, and all eight compiled document assets match the prior build.

Before the release commit, the cumulative branch was at `9f1a5f4557d17258d24a68676036e4554edfb4ad`. The proposed source export included 229 Git-visible files. All 79 deleted tracked paths have existing replacements in the path map. The working tree had 47 tracked modifications, 79 tracked deletions and 139 new untracked files. The index was clean at that checkpoint.
