import { createTranslation } from './create';
import { en } from './en';

export const enGB = createTranslation({
  conflicts: en.conflicts,
  loan: { submittingDescription: 'You can go back while we process the check-out. Check the key status in the cabinet.' },
  scan: { actionFailed: 'This action cannot be completed right now. Please try again later.' },
  auth: { signUp: { acceptPrivacy: 'I acknowledge the Privacy Notice.' } },
  account: { privacyPolicy: 'Privacy Notice' },
  legal: { privacyTitle: 'Privacy Notice' },
});
