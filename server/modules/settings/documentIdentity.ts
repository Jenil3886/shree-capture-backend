import type { Settings } from '../workspace/workspaceModel.js';
import { businessContactSchema } from '../enquiries/businessContact.js';

export function documentIdentity(settings: Settings) {
  const { businessContact, businessProfile, ...studio } = settings;
  if (businessProfile?.useBusinessContactOnDocuments) {
    const parsed = businessContactSchema.safeParse(businessContact);
    if (parsed.success) {
      studio.contacts = '+' + parsed.data.calling;
      studio.email = parsed.data.email;
    }
  }
  const branding = businessProfile?.branding;
  const brand =
    branding &&
    (branding.documentLogo ||
      branding.watermark ||
      branding.watermarkEnabled !== undefined ||
      branding.watermarkOpacity !== undefined ||
      branding.watermarkSize !== undefined)
      ? {
          logo: branding.documentLogo,
          watermark: branding.watermark,
          watermarkEnabled: branding.watermarkEnabled,
          watermarkOpacity: branding.watermarkOpacity,
          watermarkSize: branding.watermarkSize,
        }
      : undefined;
  return { studio, brand };
}
