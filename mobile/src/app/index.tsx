import { useCallback, useRef, useState } from 'react';
import { Alert } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { loadSavedPairing } from '../sync/storage';
import { Library } from '../library';
import { listBooks, pickBooks, removeBook } from '../storage';
import type { Book } from '../types';

function open(book: Book) {
  router.push({ pathname: '/read', params: { id: book.id } });
}

export default function Shelf() {
  const [books, setBooks] = useState<Book[]>([]);
  const [message, setMessage] = useState('');
  const [paired, setPaired] = useState(false);
  const busy = useRef(false);
  const refresh = useCallback(async () => {
    try { setPaired(!!loadSavedPairing()); setBooks(await listBooks()); }
    catch (error) { Alert.alert('Could not load library', String(error)); }
  }, []);
  useFocusEffect(useCallback(() => { void refresh(); }, [refresh]));

  async function update(remove?: Book) {
    if (busy.current) return;
    busy.current = true;
    setMessage(remove ? 'Removing comic…' : 'Importing comics…');
    try {
      if (remove) await removeBook(remove);
      else {
        const added = await pickBooks();
        if (added.length === 1) open(added[0]);
      }
    } catch (error) {
      Alert.alert(remove ? 'Could not remove comic' : 'Import error', String(error));
    } finally {
      await refresh();
      busy.current = false;
      setMessage('');
    }
  }

  return <Library paired={paired} books={books} onOpen={open} onRemove={book => void update(book)}
    onImport={() => void update()} notice={message ? { message } : null}
    onPair={() => router.push('/pair')} />;
}

