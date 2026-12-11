import { createTranslation } from './create';

export const enGB = createTranslation({
  scan: { actionFailed: 'This action cannot be completed right now. Please try again later.' },
  auth: { signUp: { acceptPrivacy: 'I acknowledge the Privacy Notice.' } },
  account: { privacyPolicy: 'Privacy Notice' },
  legal: { privacyTitle: 'Privacy Notice' },
});
