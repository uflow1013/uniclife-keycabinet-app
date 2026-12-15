import { act, fireEvent, render } from '@testing-library/react-native';

import { ApiError } from '../src/api/client';
import SignInRoute from '../src/app/(auth)/sign-in';

const mockSignIn = jest.fn();
const mockReplace = jest.fn();
let mockOnline = true;

jest.mock('@/app-state', () => ({
  useApp: () => ({
    actions: { signIn: mockSignIn },
    currentUser: null,
    state: { hydrated: true, online: mockOnline },
  }),
}));
jest.mock('@/api/config', () => ({
  apiConfig: { appEnvironment: 'dev', baseUrl: 'http://127.0.0.1:4000/api/v1' },
}));
jest.mock('@/config/developer', () => ({ localPasswordResetEnabled: false }));
jest.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
  translate: (key: string) => key,
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  router: { replace: (...args: unknown[]) => mockReplace(...args) },
}));

beforeEach(() => {
  mockOnline = true;
  mockSignIn.mockReset();
  mockReplace.mockReset();
});

async function openFilledForm() {
  const screen = await render(<SignInRoute />);
  await fireEvent.changeText(screen.getByPlaceholderText('auth.fields.emailPlaceholder'), ' MEMBER@example.com ');
  await fireEvent.changeText(screen.getByPlaceholderText('auth.fields.passwordPlaceholder'), 'example-password');
  return screen;
}

it('keeps the form visible while signing in and ignores a second keyboard submit', async () => {
  let completeSignIn!: () => void;
  mockSignIn.mockReturnValue(new Promise<void>((resolve) => {
    completeSignIn = resolve;
  }));
  mockOnline = false;
  const screen = await openFilledForm();

  expect(screen.getByText('auth.signIn.networkRequired')).toBeTruthy();

  await fireEvent.press(screen.getByRole('button', { name: 'auth.signIn.submit' }));

  expect(screen.getByRole('button', { name: 'auth.signIn.signingIn' })).toBeDisabled();
  expect(screen.getByPlaceholderText('auth.fields.emailPlaceholder')).toBeTruthy();
  expect(mockReplace).not.toHaveBeenCalled();

  await fireEvent(screen.getByPlaceholderText('auth.fields.passwordPlaceholder'), 'submitEditing');

  expect(mockSignIn).toHaveBeenCalledTimes(1);
  expect(mockSignIn).toHaveBeenCalledWith({
    email: 'member@example.com',
    password: 'example-password',
  });

  await act(async () => completeSignIn());

  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith('/(tabs)');
});

it.each(['OFFLINE', 'REQUEST_TIMEOUT'])('explains %s inline and enables another sign-in attempt', async (code) => {
  mockSignIn.mockRejectedValueOnce(new ApiError(0, code, 'Network unavailable'));
  const screen = await openFilledForm();

  await fireEvent.press(screen.getByRole('button', { name: 'auth.signIn.submit' }));

  expect(screen.getByText('auth.signIn.networkRequired')).toBeTruthy();
  expect(screen.queryByText('auth.errors.invalidCredentials')).toBeNull();
  expect(screen.getByRole('button', { name: 'auth.signIn.submit' })).toBeEnabled();
  expect(mockReplace).not.toHaveBeenCalled();
});

it.each(['INVALID_CREDENTIALS', 'UNAUTHORIZED'])('keeps %s separate from any offline hint', async (code) => {
  mockOnline = false;
  mockSignIn.mockRejectedValueOnce(new ApiError(401, code, 'Authentication failed'));
  const screen = await openFilledForm();

  await fireEvent.press(screen.getByRole('button', { name: 'auth.signIn.submit' }));

  expect(screen.getByText('auth.errors.invalidCredentials')).toBeTruthy();
  expect(screen.queryByText('auth.signIn.networkRequired')).toBeNull();
  expect(mockReplace).not.toHaveBeenCalled();
});
