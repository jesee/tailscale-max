import { Platform } from 'react-native';

export const colors = {
  bg: '#0F172A',
  surface: '#1E293B',
  surfaceElevated: '#263348',
  surfacePressed: '#334155',
  border: '#334155',
  borderSubtle: '#1E293B',
  text: '#F8FAFC',
  textMuted: '#94A3B8',
  textDim: '#64748B',
  primary: '#38BDF8',
  primaryDark: '#0284C7',
  primaryBg: 'rgba(56, 189, 248, 0.14)',
  success: '#22C55E',
  successBg: 'rgba(34, 197, 94, 0.15)',
  warning: '#F59E0B',
  warningBg: 'rgba(245, 158, 11, 0.15)',
  danger: '#EF4444',
  dangerBg: 'rgba(239, 68, 68, 0.15)',
  info: '#818CF8',
  infoBg: 'rgba(129, 140, 248, 0.15)',
  terminalBg: '#090D16',
} as const;

export const monoFont = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});
