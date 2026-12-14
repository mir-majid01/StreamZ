import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AdultVideoItem } from '@/src/services/AdultCatalogService';

const VIP_FAVORITES_STORAGE_KEY = 'streamz.vipFavorites.v1';

export interface VipFavoriteEntry extends AdultVideoItem {
  savedAt: number;
}

type Listener = (items: VipFavoriteEntry[]) => void;

const listeners = new Set<Listener>();
let cache: VipFavoriteEntry[] | null = null;

function notify(items: VipFavoriteEntry[]): void {
  cache = items;
  listeners.forEach((cb) => {
    try {
      cb(items);
    } catch {
      /* ignore listener errors */
    }
  });
}

async function persist(items: VipFavoriteEntry[]): Promise<void> {
  notify(items);
  await AsyncStorage.setItem(VIP_FAVORITES_STORAGE_KEY, JSON.stringify(items)).catch(
    () => undefined,
  );
}

export async function listVipFavorites(): Promise<VipFavoriteEntry[]> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(VIP_FAVORITES_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const list = Array.isArray(parsed) ? (parsed as VipFavoriteEntry[]) : [];
    cache = list;
    return list;
  } catch {
    cache = [];
    return [];
  }
}

export function subscribeVipFavorites(listener: Listener): () => void {
  listeners.add(listener);
  void listVipFavorites().then((items) => listener(items));
  return () => {
    listeners.delete(listener);
  };
}

export async function toggleVipFavorite(video: AdultVideoItem): Promise<boolean> {
  const current = await listVipFavorites();
  const exists = current.some((item) => item.id === video.id);
  if (exists) {
    await persist(current.filter((item) => item.id !== video.id));
    return false;
  }
  const entry: VipFavoriteEntry = { ...video, savedAt: Date.now() };
  await persist([entry, ...current]);
  return true;
}

export async function removeVipFavorite(id: string): Promise<void> {
  const current = await listVipFavorites();
  await persist(current.filter((item) => item.id !== id));
}
