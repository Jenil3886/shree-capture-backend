# Refactor checklist

Branch `refactor/code-structure` was created from fetched `origin/staging` at `9f1a5f4557d17258d24a68676036e4554edfb4ad`. The starting working tree was clean.

## Architecture

- Before. Flat `server/` tree with one app assembly, shared workspace records and commands, and feature-specific routers.
- Target. Domain modules, explicit database initialization, middleware and infrastructure boundaries.

## Milestones

- [x] Fetch and verify the staging base and isolate all application edits on the refactor branch.
- [x] Archive the staging source and start baseline type, lint, build and regression runs on Node 24.24.0.
- [x] Inventory source ownership, dependencies and oversized modules.
- [x] Reorganize source paths, update consumers and verify module resolution.
- [x] Extract substantial responsibilities from high-coupling modules.
- [x] Verify backend response contracts against the Studio integration and visual runs.
- [x] Run production builds, existing local regression suites and clean installs.
- [x] Compare baseline and final measurements and finish developer documentation.

## Source audit and milestones

- Inventory. All 81 original server source paths were included in the source and dependency inventories. The largest concentrations were workspace records, sample-package routes, editing, team pay, quotation service, structured estimate routes and billing.
- Boundaries. After moving domain and infrastructure files, the typecheck and lint passed. Database asset paths and script imports were checked for both source and compiled layouts. The route split retained mount order and Express request-body limits.
- Workspace setup. Extracted index definitions, existing account initialization, command schema, replay commit, document preview and download, reporting, dashboard, audit and team access. The legacy route dispatcher retains its original path and determines the specialized handler.
- Domain extraction. Separated billing validation/posting/reporting, editing state/projections, assignment scheduling and validation, IAM inventory and grants, quotation and estimate collection definitions, and team member roster/portrait handling.
- Dependency review. A staging static runtime-import cycle between workspace commands and structured estimates was removed. All final static runtime imports are acyclic. The refactor preserves pinned dependencies.
- Verification checkpoint. An initial refactor run passed 158 tests with the optional synthetic pilot skipped. The pilot's subprocess path was updated and the optional fixture passed separately with the failpoint-enabled replica set. The remaining clean-build rerun uses the latest application source. The separate HTTPS script reproduces the same stale outage-text assertion on staging.

## Final checkpoint

The clean backend run passed 158 tests. The optional pilot fixture initially failed at a stale subprocess import. After updating the path and enabling test commands in its separate MongoDB fixture, the two pilot tests passed, covering the remaining case. The independent HTTPS browser script has the same outage-copy timeout on staging and on this branch.

Working branch `refactor/code-structure` at `9f1a5f4557d17258d24a68676036e4554edfb4ad`. The application edits and documentation were uncommitted at that checkpoint. See [the report](REFACTOR-REPORT.md) for evidence and recorded scope.

## Phase 2

- [x] Preserve the existing working tree and branch.
- [x] Review quotation, structured estimates, editing, workspace, package, payroll, booking and client responsibilities.
- [x] Replace stale HTTPS copy assertions and distinguish connectivity probes from authorization invalidation.
- [x] Prepare the clean source export with all new paths included.
- [x] Record the final full regression and verification results.

159 regressions and the standalone HTTPS run passed. The readiness script and all relocated source and compiled references resolved.
