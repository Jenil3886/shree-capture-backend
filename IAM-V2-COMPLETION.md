# IAM V2 completion checklist

Work stays on the existing `feature/iam-v2` branches in the backend and Studio. Keep the IAM working changes and production records intact. The module coverage from the preceding implementation is recorded in the native IAM verification report in the shared workspace output directory.

- [x] 1. Sales and client operations
  - [x] Dashboard with scoped upcoming shoot metrics
  - [x] Scoped follow-up totals. Financial dashboard metrics are tracked in Milestone 3.
  - [x] Native enquiry details, manual creation and follow-up grants
  - [x] Native scoped Clients directory and profile views
  - [x] Native client creation grant
  - [x] Legacy estimate contact updates with a separate all-client edit grant. The client module has no standalone edit workflow.
  - [x] Native estimate list with scoped search and status filters
  - [x] Legacy and structured detail, drafts, revisions, issuance, and accepted agreement workflows. Offline structured acceptance remains an Owner evidence operation.
  - [x] Native scoped booking list
  - [x] Booking detail, legacy schedule and coverage, conversion, and cancellation. Structured agreement timing and conversion keep Owner approvals and exception controls.
  - [x] Verify sales selectors, cross-record restrictions and transactional rules
- [x] 2. Operational management
  - [x] Native scoped Calendar views
  - [x] Start and submit own shoot assignments and assigned editing work
  - [x] Calendar mutations, planning and administrative assignment operations
  - [x] Editing reviews, approvals, cancellations and delivery
  - [x] Team member profile management and professional self-service
- [x] 3. Financial permissions
  - [x] Native all-record views for Expenses and the legacy photography report
  - [x] Separate permissions for Payments, Expenses, Team Payments, integrated Profit & Loss, sensitive writes and exports
- [x] 4. Documents and media
  - [x] Scoped register metadata and public photo catalogue view in Studio
  - [x] Authorized document previews, PDF downloads, native exports and portfolio/photo writes
- [x] 5. Backend route and command classification
- [x] 6. Native Studio IAM and responsive role editor
- [x] 7. Compatibility, migration, session invalidation and rollback verification
- [x] 8. Full acceptance, regression, builds, screenshots and final report

## Resume point

Milestones 1 through 8 are complete locally. The acceptance report and browser captures are in the shared `output/iam` directory. Both IAM working trees are ready for review on their existing branches.

## Milestone 1 checkpoint

New grants are opt-in. Older role records containing summary scopes continue to authorize their existing summary API projections. Opening native enquiry details, estimate lists, booking lists, or the Dashboard requires the corresponding new grant.

| Native surface | Implemented in this checkpoint | Still pending |
| --- | --- | --- |
| Dashboard | Assigned or all upcoming shoots, projected to names and dates. No financial data in the scoped view. | Other independently authorized dashboard metrics. |
| Enquiries | Assigned or all details, search and direct lookup. All-scope users can separately be allowed to log an enquiry or update a follow-up. Contact information and the client picker require all-client access. Creating a client during intake also requires client creation. | Additional enquiry scopes for independent responsibility where supported. |
| Clients | Existing scoped directory and contact view. Explicit all-scope Create permission exposes the native creation form. | Any additional profile operations supported by the product. |
| Estimates | Assigned or all native list with explicit list grant. Search and status filters apply after scope. | Native detail, creation, editing, revisions, issuance, approval and conversion. |
| Bookings | Assigned or all native list with explicit list grant. Project scope applies before search and paging. | Native detail, reassignment, schedule and booking management. |

### Route and command checkpoint

- `GET /operations/dashboard` projects upcoming shoot names and dates and never returns the old dashboard's global finance payload to a custom role.
- `GET /sales/enquiries` requires the enquiry Details grant and scopes data before filters, search, and paging. Exact requests outside the scope return 404. Related quotation IDs are excluded from the custom response.
- `GET /sales/estimates` and `GET /sales/bookings` require explicit List grants. The native rows omit document content and financial values. Detail endpoints retain their current restrictions.
- `GET /clients/options` requires both all-client access and all-enquiry creation and detail grants for a custom role. The duplicate-check `POST` remains restricted.
- `POST /commands` accepts three custom sales operations only. Each transaction rechecks the active session, role and team member; validates operation and references; and commits the revision, replay receipt and audit event together. The response is a receipt.
- The opt-in alternate authority writer retains its existing epoch fence. Custom sales writes are denied while that writer is active and must be integrated and verified there before enabling those workflows in that mode.

### Next work

Historical checkpoint. The native follow-up below supersedes this initial sales gap list. Milestones 2–8 remain open.

### Estimate and booking implementation handoff

- Legacy authoring uses `GET /sales/estimate` and the `quote.save`, `quote.issue` and `quote.accept` commands. `quote.save` can rewrite the linked client and associate an enquiry. Treat those as separate affected records when authorizing drafts and revisions. An unrelated client or enquiry identifier in input must never authorize the target estimate.
- Structured estimate authoring and issuance use their existing dedicated routes and quotation controls. Their revision and archival rules apply independently of legacy authoring.
- Booking detail composes estimates, documents, financial and delivery data. Add separate subview projections and capabilities instead of delegating the unrestricted aggregate. Conversion, amendments and cancellation coordinate workflow state, documents and schedule reservations.
- Continue to use the existing finance and document services as the execution authority. Read or write permission in one sales module does not imply access to associated payments or snapshots.

## Verification at this checkpoint

- Focused backend integration and production-built Studio Chrome workflows passed 21 tests. The synthetic Manager created a client, logged and updated an enquiry, and verified replay produces one audit event. The same browser test exercised Dashboard and native list gating, and the IAM API fixture checked assignment boundaries, ungranted linked-record reads, and enquiry lookup.
- Backend and Studio lint, TypeScript and production builds passed.
- The light-theme desktop sales workflow screenshot is in the shared output directory as `output/iam/iam-native-enquiries-1440.png`.
- Full Studio regression suite passed 37 tests.
- Extended backend suite passed 132 tests. Its one opt-in migration parity case was run separately and both tests in that suite passed.
- Both working directories passed `git diff --check`. Both changesets remain local and uncommitted.

## Milestone 1 follow-up checkpoint

- [x] Native legacy estimate detail, draft creation, revision, issuance, recorded acceptance and conversion use explicit grants and existing document sequencing.
- [x] Native booking detail uses a dedicated schedule projection, with event filtering for assigned members. Legacy coverage, rescheduling, cancellation, and completion use separate permissions and existing transitions.
- [x] Structured staff authoring, revision history, quotation preview, issuance, secure link rotation, operational readiness, conversion, accepted timing and cancellation use explicit grants. The verified client acceptance path still supplies the agreement evidence.
- [x] Restricted dashboard adds due follow-up totals only when dashboard and enquiry grants both authorize all related records.
- [x] Focused verification of cross-client estimate revision, unissued conversion rejection, accepted booking operations, financial response redaction, and immutable structured archive. The focused run passed 17 tests, including the native browser workflow against Chrome and disposable MongoDB.
- [x] Boundary regression passed with 133 backend tests, 37 Studio tests, and 2 separate parity tests. The extended profile skips the opt-in parity test that was run separately. Lint, TypeScript, and production builds passed.

Existing product boundaries remain in force. Structured offline acceptance and override evidence remain Owner decisions. Production structured issuance retains its existing launch gate. Structured booking preparation, supplier and resource management, team allocation and handoff are part of Milestone 2. Collection, refunds, advance exceptions and selection of unrelated payment credits are controlled financial actions in Milestone 3. Archived PDF access belongs to Milestone 4. Operational confirmation can consume advances already reserved and verified for that exact agreement. The standalone client screen has no existing Edit operation; its supported contact update runs through a legacy estimate draft with an explicit client edit grant.

### Milestone 2 route entry points

`server/modules/bookings/operations.ts` owns Calendar projections and its planning selectors. `server/modules/assignments/assignments.ts` serializes schedule changes with workspace revision checkpoints and implements work assignment transitions. `server/modules/editing/editing.ts` owns editing job, output and task workflows. `server/modules/team-members/teamMembers.ts` contains the professional profile directory and separate account and invitation management commands. Preserve these distinction boundaries when extending the frontend and avoid handing scope-limited actors a built-in manager identity.

### Milestone 2 working checkpoint

- Added transactional, opt-in checks for stand-alone calendar planning and shoot assignment administration. Scheduling selectors omit unrelated editing jobs and delivery deadline titles.
- Added native editing workflow grants for creating jobs, planning outputs, allocating editors, reviewing or approving work, cancelling jobs, and recording delivery. Commercial terms remain separately restricted.
- Added native professional member directory and profile grants. Own-profile edits apply to contact information and availability. Profile administration does not grant account access or alter Owner notes, eligibility or account status.
- Added authorized structured booking controls for equipment reservations and custody, supplier confirmation, coverage completion, production stages, operational deadlines and handoff. Operational approval uses the existing accepted version, evidence and reservation checks. Payment milestones and overrides stay separately restricted.
- The focused native Chrome flow passed for delegated calendar creation, a new vacancy, shoot approval, acceptance of submitted editing work, client approval, final handoff, member creation and mobile own-profile editing. It checked that the same users cannot open unauthorized assignments or professional records, change commercial terms, or grant Studio access.
- The structured booking integration case passed a delegated production stage update and denied a payment trigger and an ungranted inventory reservation.
- Boundary verification covered all backend cases across the extended run and the focused rerun. The extended run passed 132 tests, skipped the opted-out migration case and caught one browser sign-in race, which passed on rerun with the synchronization fix. The Studio suite passed all 37 tests. Lint, TypeScript and builds passed.

| Operational surface | Native routes and authorization |
| --- | --- |
| Calendar | `GET /operations/calendar` projects authorized events. `POST /commands` rechecks the standalone shoot and requires Create, Schedule or Release separately. Client selection requires all-client access. |
| Work Assignments | `GET /assignments` and exact lookups project authorized shoot work. Project and availability selectors require scheduling grants. `POST /assignments` validates the operation, target and current role before the same transactional scheduling write. |
| Editing & Delivery | `GET /editing` and exact lookups distinguish assigned work from all jobs. `POST /editing` uses the existing revision, job, output and task checks with separate planning, allocation, review and delivery grants. Commercial terms remain restricted. |
| Structured booking operations | `POST /quotations/operations` verifies the exact accepted revision and evidence. Resource custody, output workflow and event completion are separate permissions. A delivery grant cannot record a payment-milestone trigger. |
| Team Members | `GET /members` scopes profiles before search and paging. `POST /members` and `PUT /members/:id` verify grants in the write transaction. Account linking, role assignment, eligibility and Owner notes remain separate. |

Focused verification also passed after correcting a browser test race that queried the editing API before sign-in completed under parallel load. The test now waits for the native editing page heading before using the authenticated API. The separate opt-in migration parity run passed 2 tests.

### Milestone 3 checkpoint

- Native Payments supports own receipts, assigned-project allocations and full finance access. Assigned totals use only authorized allocations and exclude unapplied funds and private references. Collection, allocation, permitted pricing edits and invoice issuance use separate all-record grants. Existing Owner-only reversals, voids, releases, settlements and timing exceptions still require the Owner.
- Native Expenses filters assigned-project records before totals, search and pagination. All-record grants can separately authorize cost entry, vendor disbursement and the existing CSV export. Expense and vendor payment writes retain workspace locking, linked-record validation and document numbering.
- Native Team Payments supports all records and professional self-service. Users can separately receive terms, approval, payment or advance application permissions with all-record access. Payment-basis changes, adjustments, reversals and settlement controls retain Owner approval. Self-service omits private remittance references and internal activity.
- Integrated Profit & Loss and its CSV require separate grants. Dashboard finance requires an all-record Dashboard grant as well as integrated report access.
- The focused local backend regression passed 19 cases, including the native Chrome flow for client collection, scope redaction, vendor payment, team disbursement, self-service and blocked exports. Relevant Studio browser suites passed 14 cases. Both production builds, TypeScript checks and lint passed.

### Milestone 4 checkpoint

- The document register, exact workspace preview and exact PDF data request share assignment rules. Assigned financial receipts are checked against their issued allocations and must be fully allocated to visible projects. Team papers require separate payroll document access.
- Structured quotation downloads use the original archived PDF, its exact revision and the same document scope. A scoped PDF reader does not gain authority to issue or share an agreement. CSV export for supported financial reports is guarded separately.
- Website Photos now has separate publishing and portfolio editor grants. Authorization is rechecked in the placement write transaction, and a revoked upload is cleaned up before it can change the published placement. The public editor receives its existing display role while backend requests keep the account’s actual custom role. The public website source was not changed.
- The document, photo and quotation suites passed 26 cases before the native fixture hit a missing portfolio build URL. The configured Chrome fixture passed the native flow on rerun, including preview-only document access, photo publication, stale revision denial, direct write denial and revocation during upload. Archived PDF bytes matched the existing checksum.

### Milestone 5 route audit

- Custom requests now enter native handlers through a method-specific allowlist. Each native handler retains its own effective-permission and record-scope checks. Workspace commands recheck authorization under the same transaction as the business write. Neither the raw aggregate route nor operational inventory becomes available through a module grant.
- Authentication, own profile and password management, session reprompt and invitation redemption continue to use the existing authentication router. Role and preset management, account-level invitations and reassignment, transfer, arbitrary session revocation, system health, backup and maintenance retain their established privileged handlers.
- Quote issuance and archive download are different actions. Current catalog pricing and proposal defaults require an all-estimate authoring or issuance grant. Structured offline acceptance, policy changes, global rates, cost overrides, evidence repair and advance exceptions retain privileged checks.
- The public catalogue remains public. An exact photo replacement uses a distinct write grant, a revision comparison and a new permission check before publication. The same account identity and assigned role are used by both Studio and the connected editor.
- Focused verification covered the route matrix, native business workflows, immutable quotation archives, account lifecycle and session revocation. All 18 cases passed.

### Milestone 6 checkpoint

The Owner role editor groups permissions by Studio area, preserves selected scopes when enabling all modules, and shows native availability using the same route policy as navigation. The editor retains search, financial and selected filters, presets, selected permission counts, reset, cancellation, and credential confirmation.

Chrome passed preset creation, application to a new role, role duplication and archiving against the actual backend. The 1440px light and 390px dark captures are in the shared `output/iam` directory as `iam-role-editor-desktop-1440.png` and `iam-role-editor-mobile-dark-390.png`. The mobile dialog remained inside the viewport.

### Milestone 7 migration and rollback

IAM grants are opt-in. The existing account schema, password hashes, member links, billing records and issued documents stay in place. Older custom roles retain their supported summary scopes. The Owner can enable new native capabilities in those roles with an explicit grant and record scope. Scope and permission changes invalidate affected sessions so the next sign-in receives fresh access.

For a reviewed release, use matching backend and Studio builds, update the backend first, then verify the Studio sign-in and role catalogue before enabling new native permissions. Start with a restricted custom role and check an allowed action and a denied record. Existing built-in roles retain their supported access. Follow the normal approval and deployment process before making any live changes.

Rollback should use matching release revisions. If work must continue under a prior role, first reassign affected accounts through Team & Access and revoke their active sessions. Restore only access definitions or assignments that need rollback. Preserve application records, issued documents and credential hashes. If older role tooling cannot edit a newer grant, retain its original revision for recovery and use a reviewed access-only change before returning to that tooling.

The alternate client and enquiry writer is a loopback-only synthetic rehearsal with an independent epoch and replay fence. It deliberately excludes custom native writes. The ordinary backend remains the authority for IAM-enabled Studio workflows. The rollback exercise uses the existing isolated migration parity harness.

The compatibility and session suite passed 18 cases. Those include replay denial, denial of privilege escalation, revocation on a role change, login after restoration to Team Member, and equality of the stored password hash before and after reassignment. The separate synthetic migration and rollback parity suite passed both cases.

### Milestone 8 consolidated verification

- Backend standard run with disposable MongoDB passed 100 tests. Its 35 optional cases were covered by the extended and separate migration profiles.
- Backend extended run passed 134 tests. Its opt-in migration case was verified separately with both parity tests passing.
- Studio passed all 37 regression tests. Browser coverage included light and dark themes, desktop, tablet, mobile and PWA workflows.
- TypeScript, ESLint, production builds and Git whitespace checks passed in both repositories.
- The architecture, permission inventory, enforcement audit, migration and rollback guidance, screenshots and test results are in `output/iam/IAM-V2-VERIFICATION.md`.
