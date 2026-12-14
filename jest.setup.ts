// Jest global setup for Tailscale Max (tsmax)
// Provide safe defaults for native browser/linking/vector-icon modules in JS tests.

jest.mock('expo-web-browser', () => ({
  openBrowserAsync: jest.fn(async () => ({ type: 'opened' })),
  openAuthSessionAsync: jest.fn(async () => ({ type: 'cancel' })),
  dismissBrowser: jest.fn(async () => {}),
}));

jest.mock('expo-linking', () => ({
  openURL: jest.fn(async () => true),
  createURL: jest.fn((path: string) => `tsmax://${path}`),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
}));
