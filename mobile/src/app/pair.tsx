import { router } from 'expo-router';
import { PairScreen } from '../sync';
import { importFile } from '../storage';

async function receive(uri: string, name: string) {
  await importFile(uri, name);
}

export default function Pairing() {
  return <PairScreen onImport={receive} onClose={() => router.canGoBack() ? router.back() : router.replace('/')} />;
}
