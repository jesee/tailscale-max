import type { ExpoConfig, ConfigContext } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'Tailscale Max',
  slug: 'tsmax',
  version: '1.0.1',
  scheme: 'tsmax',
  orientation: 'portrait',
  userInterfaceStyle: 'dark',
  android: {
    package: 'com.tsmax.app',
    versionCode: 2,
    allowBackup: false,
    adaptiveIcon: {
      backgroundColor: '#0F172A',
    },
    permissions: [
      'android.permission.INTERNET',
      'android.permission.ACCESS_NETWORK_STATE',
      'android.permission.ACCESS_WIFI_STATE',
      'android.permission.CHANGE_NETWORK_STATE',
      'android.permission.FOREGROUND_SERVICE',
      'android.permission.FOREGROUND_SERVICE_SYSTEM_EXEMPTED',
      'android.permission.FOREGROUND_SERVICE_SPECIAL_USE',
      'android.permission.POST_NOTIFICATIONS',
    ],
  },
  plugins: [
    'expo-router',
    'expo-dev-client',
    [
      'expo-build-properties',
      {
        android: {
          minSdkVersion: 26,
          compileSdkVersion: 37,
          targetSdkVersion: 35,
          buildToolsVersion: '37.0.0',
          cmakeVersion: '3.22.1',
        },
      },
    ],
    './plugins/withTsmaxAndroid',
  ],
  experiments: {
    typedRoutes: true,
  },
});
