export const permissionInventory = [
  {
    key: 'dashboard',
    label: 'Dashboard',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    summaryExport: false,
    detail:
      'View upcoming shoot names and dates for the selected scope. Financial totals and client details are excluded.',
  },
  {
    key: 'clients',
    label: 'Clients',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'View associated client names for assigned projects, or the full contact directory with all-records access. Financial and project records require separate access.',
    actions: [
      { key: 'create', scopes: ['all'], label: 'Create clients' },
      { key: 'contact', scopes: ['all'], label: 'Edit client contact details' },
      {
        key: 'edit',
        scopes: ['all'],
        label: 'Update the linked contact when saving an estimate',
      },
    ],
  },
  {
    key: 'enquiries',
    label: 'Enquiries',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'Native details include shoot requests and follow-up notes. Client phone numbers require separate contact directory access.',
    actions: [
      {
        key: 'link',
        scopes: ['all'],
        label: 'Associate an enquiry with an estimate',
        requires: 'details',
      },
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View enquiry requests and notes',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Log manual enquiries',
      },
      {
        key: 'followup',
        scopes: ['all'],
        requires: 'details',
        label: 'Update enquiry follow-ups',
      },
    ],
  },
  {
    key: 'estimates',
    label: 'Estimates',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    actions: [
      {
        key: 'share',
        scopes: ['all'],
        requires: 'structured',
        label: 'Generate and rotate secure quotation links',
      },
      {
        key: 'structured',
        scopes: ['all'],
        requires: 'details',
        label: 'Access detailed proposals and their client snapshots',
        requiresModule: 'clients',
      },
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View legacy estimate details and prices',
      },
      {
        key: 'create',
        scopes: ['all'],
        label: 'Create legacy estimate drafts',
        requiresModule: 'clients',
        requires: 'details',
      },
      {
        key: 'revise',
        scopes: ['all'],
        label: 'Save legacy estimate revisions',
        requiresModule: 'clients',
        requiresModuleAction: 'edit',
        requires: 'details',
      },
      {
        key: 'issue',
        scopes: ['all'],
        label: 'Issue an immutable legacy quotation',
        requires: 'details',
      },
      {
        key: 'accept',
        scopes: ['all'],
        label: 'Record acceptance of an issued legacy quotation',
        requires: 'details',
      },
      {
        key: 'list',
        scopes: ['assigned', 'all'],
        label: 'View the native estimate list',
      },
    ],
    detail: 'Estimate references for authorized bookings. Prices are excluded.',
  },
  {
    key: 'bookings',
    label: 'Bookings',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    actions: [
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View the booking event schedule',
      },
      {
        key: 'convert',
        scopes: ['all'],
        label: 'Create a booking from a recorded estimate acceptance',
        requires: 'details',
      },
      {
        key: 'schedule',
        scopes: ['all'],
        label: 'Reschedule legacy booking events',
        requires: 'details',
      },
      {
        key: 'coverage',
        scopes: ['all'],
        label: 'Update legacy booking coverage',
        requires: 'details',
      },
      {
        key: 'cancel',
        scopes: ['all'],
        label: 'Cancel a legacy booking',
        requires: 'details',
      },
      {
        key: 'complete',
        scopes: ['all'],
        label: 'Complete a booking after delivery',
        requires: 'details',
      },
      {
        key: 'resources',
        scopes: ['all'],
        requires: 'details',
        label:
          'Manage equipment allocations, supplier confirmations and custody for structured bookings',
      },
      {
        key: 'recordEvent',
        scopes: ['all'],
        requires: 'details',
        label: 'Record coverage completion for structured events',
      },
      {
        key: 'list',
        scopes: ['assigned', 'all'],
        label: 'View the native booking list',
      },
    ],
    detail: 'Booking status and date. Payment and pricing data are excluded.',
  },
  {
    key: 'calendar',
    label: 'Calendar',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    actions: [
      {
        key: 'create',
        scopes: ['all'],
        label: 'Create standalone shoots',
        requiresModule: 'clients',
      },
      {
        key: 'schedule',
        scopes: ['all'],
        label: 'Reschedule standalone shoots',
      },
      {
        key: 'release',
        scopes: ['all'],
        label: 'Release legacy crew reservations',
      },
    ],
    detail:
      'Shoot dates. Assigned access includes only the member’s own event assignments.',
  },
  {
    key: 'assignments',
    label: 'Work Assignments',
    scopes: ['own', 'all'],
    nativeScopes: ['own', 'all'],
    detail:
      'Own scope opens native shoot work. Internal notes, history and pay are excluded.',
    actions: [
      {
        key: 'details',
        scopes: ['all'],
        label: 'View the full work assignment schedule and operational plans',
      },
      {
        key: 'plan',
        scopes: ['all'],
        requires: 'details',
        label: 'Create vacancies and edit assignment plans',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Assign and reassign crew',
      },
      {
        key: 'approve',
        scopes: ['all'],
        requires: 'details',
        label: 'Confirm reservations and review submitted work',
      },
      {
        key: 'cancel',
        scopes: ['all'],
        requires: 'details',
        label: 'Cancel work assignments',
      },
      {
        key: 'edit',
        scopes: ['own'],
        label: 'Start and submit own shoot work',
      },
    ],
  },
  {
    key: 'delivery',
    label: 'Editing & Delivery',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'Assigned scope opens the native editing queue. Editing permits starting and submitting the member’s own tasks.',
    actions: [
      {
        key: 'details',
        scopes: ['all'],
        label: 'View all editing jobs, work files and review evidence',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Create standalone editing jobs with authorized clients',
        requiresModule: 'clients',
      },
      {
        key: 'plan',
        scopes: ['all'],
        requires: 'details',
        label: 'Manage editing plans, outputs and files',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Assign, replace and release editors',
      },
      {
        key: 'approve',
        scopes: ['all'],
        requires: 'details',
        label: 'Review, return and approve editing work',
      },
      {
        key: 'cancel',
        scopes: ['all'],
        requires: 'details',
        label: 'Cancel standalone editing jobs',
      },
      {
        key: 'deliver',
        scopes: ['all'],
        requires: 'details',
        label: 'Record final handoff after approval',
      },
      {
        key: 'edit',
        scopes: ['assigned'],
        label: 'Start and submit assigned editing work',
      },
    ],
  },
  {
    key: 'members',
    label: 'Team Members',
    scopes: ['own', 'all'],
    nativeScopes: ['own', 'all'],
    detail:
      'Professional profiles and business contact information. Account access, pay and Owner notes are excluded.',
    actions: [
      {
        key: 'details',
        scopes: ['own', 'all'],
        label: 'View authorized professional profiles and contact details',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Create a professional profile without granting Studio access',
      },
      {
        key: 'edit',
        scopes: ['own', 'all'],
        requires: 'details',
        label:
          'Update professional profiles. Own scope can only update contact information and availability.',
      },
    ],
  },
  {
    key: 'payments',
    label: 'Payments',
    scopes: ['own', 'assigned', 'all'],
    nativeScopes: ['own', 'assigned', 'all'],
    detail:
      'Sensitive. Assigned scope shows amounts allocated to authorized projects. Own scope shows receipts recorded by the signed-in account.',
    actions: [
      {
        key: 'details',
        scopes: ['own', 'assigned', 'all'],
        label: 'Open the native payments ledger and authorized balances',
      },
      {
        key: 'create',
        scopes: ['all'],
        requires: 'details',
        label: 'Record client collections and unallocated advances',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Apply available client funds to authorized balances',
      },
      {
        key: 'edit',
        scopes: ['all'],
        requires: 'details',
        label: 'Edit permitted commercial terms and prepare invoice drafts',
      },
      {
        key: 'issue',
        scopes: ['all'],
        requires: 'details',
        label: 'Issue invoices and account statements',
      },
      {
        key: 'refund',
        scopes: ['all'],
        requires: 'details',
        label: 'Record a refund against an existing receipt',
      },
    ],
  },
  {
    key: 'documents',
    label: 'Document Register',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'View issued document references in the native register. Assigned scope shows metadata tied to assigned bookings. Document contents, payroll papers and downloads require separate access.',
    actions: [
      {
        key: 'details',
        scopes: ['assigned', 'all'],
        label: 'View contents of authorized document snapshots',
      },
      {
        key: 'download',
        scopes: ['assigned', 'all'],
        label: 'Download authorized PDFs or use the Studio print action',
      },
    ],
  },
  {
    key: 'team-payments',
    label: 'Team Payments',
    scopes: ['own', 'all'],
    nativeScopes: ['own', 'all'],
    detail:
      'Sensitive. Own scope shows the linked member’s compensation and disbursements. All scope includes assignment charges, payroll and team advances.',
    actions: [
      {
        key: 'details',
        scopes: ['own', 'all'],
        label: 'View the native team ledger',
      },
      {
        key: 'edit',
        scopes: ['all'],
        requires: 'details',
        label: 'Manage assignment compensation agreements',
      },
      {
        key: 'approve',
        scopes: ['all'],
        requires: 'details',
        label: 'Approve earned compensation',
      },
      {
        key: 'pay',
        scopes: ['all'],
        requires: 'details',
        label: 'Record team disbursements and advances',
      },
      {
        key: 'allocate',
        scopes: ['all'],
        requires: 'details',
        label: 'Apply a team advance to an approved charge',
      },
      {
        key: 'download',
        scopes: ['own', 'all'],
        requires: 'details',
        label: 'View and download authorized team payment documents',
      },
    ],
  },
  {
    key: 'expenses',
    label: 'Expenses',
    scopes: ['assigned', 'all'],
    nativeScopes: ['assigned', 'all'],
    detail:
      'Sensitive. Assigned scope shows vendor costs allocated to authorized projects. All scope includes general overhead and vendor liabilities.',
    actions: [
      {
        key: 'create',
        scopes: ['all'],
        label: 'Record a vendor expense or general Studio overhead',
      },
      {
        key: 'pay',
        scopes: ['all'],
        label: 'Record a vendor disbursement and issue its voucher',
      },
    ],
  },
  {
    key: 'profit-loss',
    label: 'Profit & Loss',
    scopes: ['all'],
    nativeScopes: ['all'],
    detail:
      'Sensitive. View the photography financial report, including booking values, collections, costs and overhead.',
    actions: [
      {
        key: 'details',
        scopes: ['all'],
        label: 'View integrated results, cash and costs across all projects',
      },
    ],
    summaryExport: false,
    nativeExport: true,
  },
  {
    key: 'activity-log',
    label: 'Activity Log',
    scopes: ['own'],
    nativeScopes: ['own'],
    detail:
      'View this account’s sign-ins and security events. Other account identities and activity are excluded.',
    summaryExport: false,
  },
  {
    key: 'media',
    label: 'Website Photos',
    scopes: ['all'],
    nativeScopes: ['all'],
    detail: 'View placements and preview public website photos.',
    summaryExport: false,
    actions: [
      {
        key: 'edit',
        scopes: ['all'],
        label: 'Replace and publish website photo placements',
      },
      {
        key: 'manage',
        scopes: ['all'],
        requires: 'edit',
        label: 'Open the connected portfolio editor',
      },
    ],
  },
  {
    key: 'website',
    label: 'Website CMS',
    scopes: ['all'],
    summaryExport: false,
    detail:
      'Manage structured website drafts. Publication and restoration require Owner access.',
    actions: [
      { key: 'drafts', scopes: ['all'], label: 'View website drafts' },
      {
        key: 'preview',
        scopes: ['all'],
        label: 'Preview drafts',
        requires: 'drafts',
      },
      {
        key: 'create',
        scopes: ['all'],
        label: 'Create content',
        requires: 'drafts',
      },
      {
        key: 'edit',
        scopes: ['all'],
        label: 'Edit content',
        requires: 'drafts',
      },
      {
        key: 'pages',
        scopes: ['all'],
        label: 'Manage page content',
        requires: 'drafts',
      },
      {
        key: 'portfolio',
        scopes: ['all'],
        label: 'Manage portfolio content',
        requires: 'drafts',
      },
      {
        key: 'services',
        scopes: ['all'],
        label: 'Manage services',
        requires: 'drafts',
      },
      {
        key: 'stories',
        scopes: ['all'],
        label: 'Manage stories',
        requires: 'drafts',
      },
      {
        key: 'navigation',
        scopes: ['all'],
        label: 'Manage navigation and footer',
        requires: 'drafts',
      },
      { key: 'seo', scopes: ['all'], label: 'Manage SEO', requires: 'edit' },
    ],
  },
  {
    key: 'editorial-media',
    label: 'Media Library',
    scopes: ['all'],
    summaryExport: false,
    detail:
      'Manage editorial photographs. Original files, withdrawal and version restoration are restricted.',
    actions: [
      { key: 'upload', scopes: ['all'], label: 'Upload photographs' },
      { key: 'metadata', scopes: ['all'], label: 'Edit photograph details' },
      {
        key: 'collections',
        scopes: ['all'],
        label: 'Manage photograph collections',
      },
      { key: 'crop', scopes: ['all'], label: 'Crop photographs' },
      { key: 'replace', scopes: ['all'], label: 'Replace photographs' },
    ],
  },
] as const;
