import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const plugins = [...(config.plugins ?? [])];
  plugins.push([
    'expo-location',
    {
      locationWhenInUsePermission: 'Boda-Tracker uses your location while you work.',
      locationAlwaysAndWhenInUsePermission: 'Boda-Tracker records your route only during an active work shift.',
      isIosBackgroundLocationEnabled: true,
      isAndroidBackgroundLocationEnabled: true,
      isAndroidForegroundServiceEnabled: true,
    },
  ]);
  plugins.push('@maplibre/maplibre-react-native');

  return {
    ...config,
    name: config.name ?? 'Boda-Tracker Rider',
    slug: config.slug ?? 'boda-tracker-rider',
    plugins,
  };
};
