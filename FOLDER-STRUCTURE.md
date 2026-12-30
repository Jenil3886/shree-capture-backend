# Folder structure

## Before

- `server/`
- `server/services/`

## Now

- `server/app.ts`
- `server/config/`
- `server/database/`
- `server/index.ts`
- `server/infrastructure/`
- `server/middleware/`
- `server/modules/`

`server/database` contains `indexes`, `initialization`, `seed`.

`server/infrastructure` contains `backup`, `documents`, `email`, `health`, `logging`, `storage`.

`server/modules` contains `activity-log`, `assignments`, `auth`, `billing`, `bookings`, `clients`, `documents`, `editing`, `enquiries`, `estimates`, `iam`, `media`, `packages`, `quotations`, `reports`, `sales`, `team-members`, `team-payments`, `workspace`.

## Original source locations

The map points to the primary replacement for each original source. See the refactor report for files split across several responsibilities.

| Original | Current |
| --- | --- |
| `server/activityLog.ts` | `server/modules/activity-log/activityLog.ts` |
| `server/app.ts` | `server/app.ts` |
| `server/approvedRateCard.ts` | `server/modules/packages/approvedRateCard.ts` |
| `server/assignments.ts` | `server/modules/assignments/assignments.ts` |
| `server/authRateLimit.ts` | `server/middleware/authRateLimit.ts` |
| `server/backupManagement.ts` | `server/infrastructure/backup/backupManagement.ts` |
| `server/billing.ts` | `server/modules/billing/billing.ts` |
| `server/bookingOperations.ts` | `server/modules/bookings/bookingOperations.ts` |
| `server/catalogueCapability.ts` | `server/modules/packages/catalogueCapability.ts` |
| `server/clientEnquiryPilot.ts` | `server/modules/clients/clientEnquiryPilot.ts` |
| `server/clients.ts` | `server/modules/clients/clients.ts` |
| `server/commercialReview.ts` | `server/modules/workspace/commercialReview.ts` |
| `server/commitments.ts` | `server/modules/bookings/commitments.ts` |
| `server/crew.ts` | `server/modules/bookings/crew.ts` |
| `server/database.ts` | `server/database/database.ts` |
| `server/deliverables.ts` | `server/modules/packages/deliverables.ts` |
| `server/documentAudit.ts` | `server/modules/documents/documentAudit.ts` |
| `server/documentNames.ts` | `server/modules/documents/documentNames.ts` |
| `server/documentNumbers.ts` | `server/modules/documents/documentNumbers.ts` |
| `server/documentRegister.ts` | `server/modules/documents/documentRegister.ts` |
| `server/editing.ts` | `server/modules/editing/editing.ts` |
| `server/emailDelivery.ts` | `server/infrastructure/email/emailDelivery.ts` |
| `server/environment.ts` | `server/config/environment.ts` |
| `server/equipment.ts` | `server/modules/bookings/equipment.ts` |
| `server/estimateDefaults.ts` | `server/modules/estimates/estimateDefaults.ts` |
| `server/estimatePayments.ts` | `server/modules/estimates/estimatePayments.ts` |
| `server/financeViews.ts` | `server/modules/billing/financeViews.ts` |
| `server/httpLog.ts` | `server/middleware/httpLog.ts` |
| `server/iamRecords.ts` | `server/modules/iam/iamRecords.ts` |
| `server/iamRoles.ts` | `server/modules/iam/iamRoles.ts` |
| `server/iamRoutes.ts` | `server/modules/iam/iamRoutes.ts` |
| `server/iamSales.ts` | `server/modules/iam/iamSales.ts` |
| `server/iamTemplates.ts` | `server/modules/iam/iamTemplates.ts` |
| `server/independentReview.ts` | `server/modules/workspace/independentReview.ts` |
| `server/index.ts` | `server/index.ts` |
| `server/invitation.ts` | `server/modules/auth/invitation.ts` |
| `server/legacyFrontend.ts` | `server/modules/workspace/legacyFrontend.ts` |
| `server/localAccessMailbox.ts` | `server/infrastructure/email/localAccessMailbox.ts` |
| `server/managedQuotation.ts` | `server/modules/quotations/managedQuotation.ts` |
| `server/memberCatalogue.ts` | `server/modules/team-members/memberCatalogue.ts` |
| `server/operations.ts` | `server/modules/bookings/operations.ts` |
| `server/packageDelivery.ts` | `server/modules/packages/packageDelivery.ts` |
| `server/packageTransfer.ts` | `server/modules/packages/packageTransfer.ts` |
| `server/password.ts` | `server/modules/auth/password.ts` |
| `server/permissions.ts` | `server/modules/iam/permissions.ts` |
| `server/personalAccess.ts` | `server/modules/auth/personalAccess.ts` |
| `server/personalWork.ts` | `server/modules/assignments/personalWork.ts` |
| `server/photoContract.ts` | `server/modules/media/photoContract.ts` |
| `server/photos.ts` | `server/modules/media/photos.ts` |
| `server/quotationArtifacts.ts` | `server/infrastructure/documents/quotationArtifacts.ts` |
| `server/quotationContent.ts` | `server/modules/quotations/quotationContent.ts` |
| `server/quotationRoutes.ts` | `server/modules/quotations/quotationRoutes.ts` |
| `server/quotationService.ts` | `server/modules/quotations/quotationService.ts` |
| `server/quotationView.ts` | `server/modules/quotations/quotationView.ts` |
| `server/readiness.ts` | `server/infrastructure/health/readiness.ts` |
| `server/reconciliation.ts` | `server/modules/billing/reconciliation.ts` |
| `server/reportSummary.ts` | `server/modules/reports/reportSummary.ts` |
| `server/reporting.ts` | `server/modules/reports/reporting.ts` |
| `server/roleImpact.ts` | `server/modules/iam/roleImpact.ts` |
| `server/sales.ts` | `server/modules/sales/sales.ts` |
| `server/samplePackageModel.ts` | `server/modules/packages/samplePackageModel.ts` |
| `server/samplePackageRoutes.ts` | `server/modules/packages/samplePackageRoutes.ts` |
| `server/samplePackageView.ts` | `server/modules/packages/samplePackageView.ts` |
| `server/seed.ts` | `server/database/seed/seed.ts` |
| `server/seedData.ts` | `server/database/seed/seedData.ts` |
| `server/serviceLog.ts` | `server/infrastructure/logging/serviceLog.ts` |
| `server/services/cloudinary.ts` | `server/infrastructure/storage/cloudinary.ts` |
| `server/stagingAdapters.ts` | `server/infrastructure/storage/stagingAdapters.ts` |
| `server/startupDatabase.ts` | `server/database/startupDatabase.ts` |
| `server/structuredEstimate.ts` | `server/modules/estimates/structuredEstimate.ts` |
| `server/structuredEstimateRoutes.ts` | `server/modules/estimates/structuredEstimateRoutes.ts` |
| `server/systemHealth.ts` | `server/infrastructure/health/systemHealth.ts` |
| `server/teamMembers.ts` | `server/modules/team-members/teamMembers.ts` |
| `server/teamPay.ts` | `server/modules/team-payments/teamPay.ts` |
| `server/websiteEnquiries.ts` | `server/modules/enquiries/websiteEnquiries.ts` |
| `server/workspaceAccess.ts` | `server/modules/auth/workspaceAccess.ts` |
| `server/workspaceActions.ts` | `server/modules/workspace/workspaceActions.ts` |
| `server/workspaceAuth.ts` | `server/modules/auth/workspaceAuth.ts` |
| `server/workspaceCommands.ts` | `server/modules/workspace/workspaceCommands.ts` |
| `server/workspaceModel.ts` | `server/modules/workspace/workspaceModel.ts` |
| `server/workspaceRecords.ts` | `server/modules/workspace/workspaceRecords.ts` |

## Phase 2 split locations

| Phase 1 file | Current owners |
| --- | --- |
| `modules/quotations/quotationService.ts` | Issuing and authorization stay in the service. Rendering leases, verified archive writes and retry scheduling moved to `quotationArtifactWorker.ts`. |
| `modules/estimates/structuredEstimateRoutes.ts` | Rate-card endpoints moved to `structuredRateCardRoutes.ts`. Structured estimate permissions, versioning and shared write receipts stay in place. |
| `modules/editing/editing.ts` | Routes remain in place. Mutations and operation permissions moved to `editingMutation.ts` and `editingPermissions.ts`. |
| `modules/workspace/workspaceCommands.ts` | The authorized dispatcher delegates estimate commands to `workspaceEstimateCommands.ts`. Shared command checks moved to `workspaceCommandChecks.ts`. |
| `modules/packages/samplePackageRoutes.ts` | Staff workflow stays in place. Public reads and PDFs are in `publicPackageRoutes.ts`, readiness in `packagePublication.ts`, and common input and missing-record handling in `packageRequest.ts`. |
| `modules/team-payments/teamPay.ts` | Route assembly stays in place. The model, calculation, projection and posting files own the ledger responsibilities. |
| `modules/bookings/bookingOperations.ts` | Equipment reads and inventory changes moved to `bookingEquipmentRoutes.ts`. Booking operations still own the shared transactional state transitions. |
| `modules/clients/clients.ts` | Request shapes, directory summaries and account projections moved into `clientQuery.ts`, `clientSummary.ts` and `clientAccount.ts`. |
