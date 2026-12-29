import { Stack } from 'expo-router';
import { useFonts, Manrope_400Regular, Manrope_500Medium, Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold } from '@expo-google-fonts/manrope';

export default function Layout() {
  const [loaded, error] = useFonts({
    Manrope: Manrope_400Regular, Manrope_400Regular, Manrope_500Medium,
    Manrope_600SemiBold, Manrope_700Bold, Manrope_800ExtraBold,
  });
  if (!loaded && !error) return null;
  return <Stack screenOptions={{ headerShown: false }} />;
}
