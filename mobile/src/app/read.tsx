import { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Reader } from '../reader';
import { listBooks, saveBook } from '../storage';
import type { Book } from '../types';

export default function ReadingScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [book, setBook] = useState<Book>();
  useEffect(() => {
    let active = true;
    listBooks().then(books => {
      if (!active) return;
      const selected = books.find(item => item.id === id);
      if (!selected) throw new Error('Comic no longer in library.');
      setBook(selected);
    }).catch(error => {
      if (active) {
        Alert.alert('Could not open comic', String(error));
        router.replace('/');
      }
    });
    return () => { active = false; };
  }, [id]);
  const change = useCallback((next: Book) => {
    setBook(next);
    saveBook(next).catch(error => Alert.alert('Could not save progress', String(error)));
  }, []);
  const back = useCallback(() => router.canGoBack() ? router.back() : router.replace('/'), []);
  return book ? <Reader book={book} onChange={change} onBack={back} /> : null;
}
