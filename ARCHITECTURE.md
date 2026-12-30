# Backend architecture

`server/index.ts` validates runtime configuration, starts the HTTP listener with readiness handling and connects MongoDB. `server/app.ts` composes the authenticated workspace, public APIs and infrastructure. Initialization is awaited in the existing order. Studio index operations go through `database/startupDatabase.ts` and `database/indexes/studioIndexes.ts`, which create the required indexes sequentially. Background tasks start after application assembly.

```mermaid
flowchart TD
  Entry["server/index.ts"] --> Listener["HTTP listener and readiness"]
  Entry --> Mongo["MongoDB client"]
  Mongo --> Init["Collections, sequential indexes and account initialization"]
  Init --> App["server/app.ts"]
  Listener --> App
  App --> Middleware["Logging, origin policy and body parsing"]
  Middleware --> Auth["Workspace session and identity"]
  Auth --> IAM["Role, record scope and delegated write checks"]
  IAM --> Domains["Workspace and domain routes"]
  Middleware --> Public["Public enquiries, packages and photos"]
  Domains --> Workflow["Domain operations and transaction boundaries"]
  Public --> Workflow
  Workflow --> Collections["Typed collection access"]
  Collections --> Mongo
  Workflow --> Infrastructure["Documents, storage, email and backup"]
```

## Request lifecycle

`app.ts` preserves registration order for public quotation routes, probes, API origin policy, body parsing and workspace routes. Auth resolves the account and active session. IAM resolves grant and record scope. Sensitive custom writes recheck access within the existing MongoDB transaction. Route handlers retain their current status and response contracts. The final error middleware preserves uploaded-file errors, session-replacement responses and service-unavailable retry headers.

`modules/workspace/workspaceRecords.ts` assembles legacy and domain routers. `workspaceRepository.ts` reads the legacy revisioned workspace, `workspaceCommandSchema.ts` parses command input and `workspaceCommit.ts` handles revisions, replays and transactional writes. Existing native feature routes retain their own record access. Report, document, audit and dashboard handlers register on the same workspace router at their original positions.

## Database and infrastructure

`database/database.ts` retains the typed collection aggregate. Estimate and quotation collection definitions are co-located with those domains. Account initialization and index registration have their own files and retain their existing collection names, indexes and transaction options.

`infrastructure` contains backup execution, email and development mailbox adapters, health and readiness, request-safe logging, storage, and document rendering and artifacts. File paths are resolved for both source and compiled layouts. Quotation and package modules own their customer-facing workflows, document state and authorization. Render configuration and production entry points still execute the existing build and startup commands.

## Phase 2 workflow boundaries

The quotation service owns state transitions and issued document identity. The artifact worker owns the render queue, lease acquisition, verified storage readback and recovery scheduling. The service supplies the existing transaction and activity recording behavior.

Structured estimate routes keep revision authorization and write receipts at the route boundary. Rate-card routes register at the same point in that pipeline and share rate approval invalidation with catalogue writes. Public packages have a dedicated route module. It gets the same publication lookups, origin rules and document service as its staff counterpart. Publication readiness is a separate policy module.

Workspace commands check the actor and clone the workspace before dispatching to the estimate workflow. Command commit still owns replay receipts, revision checks and persistence. Billing, booking, editing and team compensation keep transactional command groups intact. The team-pay route assembles validation, ledger projection, calculations and posting and reuses the same sequence and audit writes. Editing mutations and permissions have separate owners, as do equipment inventory routes and booking workflow transitions. Client query shapes, directory summaries and account projections live beside the client routes.
