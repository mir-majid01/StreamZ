import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';
import {
  downloadFileRanged,
  probeRangeSupport,
  RANGED_MIN_FILE_BYTES,
} from '@/src/utils/rangedDownload';
import {
  promoteValidatedPartFile,
  recoverPendingPromotion,
  validateMediaFileWithHandle,
} from '@/src/utils/mediaFileValidation';

const VIP_DOWNLOADS_STORAGE_KEY = 'streamz.vipDownloads.v1';
const VIP_MIN_FILE_BYTES = 16_384;

export type VipDownloadStatus = 'downloading' | 'completed' | 'failed';

export interface VipDownloadEntry {
  id: string;
  title: string;
  thumbUrl: string;
  qualityLabel: string;
  durationLabel: string;
  localUri: string;
  sizeBytes: number;
  status: VipDownloadStatus;
  errorMessage?: string;
  createdAt: number;
}

type Listener = (items: VipDownloadEntry[]) => void;

const listeners = new Set<Listener>();
let cache: VipDownloadEntry[] | null = null;

function notify(items: VipDownloadEntry[]): void {
  cache = items;
  listeners.forEach((cb) => {
    try {
      cb(items);
    } catch {
      /* ignore listener errors */
    }
  });
}

async function persist(items: VipDownloadEntry[]): Promise<void> {
  notify(items);
  await AsyncStorage.setItem(VIP_DOWNLOADS_STORAGE_KEY, JSON.stringify(items)).catch(
    () => undefined,
  );
}

export async function listVipDownloads(): Promise<VipDownloadEntry[]> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(VIP_DOWNLOADS_STORAGE_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    const list = Array.isArray(parsed) ? (parsed as VipDownloadEntry[]) : [];
    for (const entry of list) {
      if (entry?.localUri) {
        try {
          await recoverPendingPromotion(new File(entry.localUri));
        } catch {
          /* keep .bak intact for a later recovery pass */
        }
      }
    }
    cache = list;
    return list;
  } catch {
    cache = [];
    return [];
  }
}

export function subscribeVipDownloads(listener: Listener): () => void {
  listeners.add(listener);
  void listVipDownloads().then((items) => listener(items));
  return () => {
    listeners.delete(listener);
  };
}

function getVipVaultDir(): Directory {
  const dir = new Directory(Paths.document, 'vip-vault');
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

export async function downloadVipVideo(params: {
  id: string;
  title: string;
  thumbUrl: string;
  mp4Url: string;
  qualityLabel: string;
  durationLabel: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}): Promise<VipDownloadEntry> {
  const current = await listVipDownloads();
  const previous = current.find((item) => item.id === params.id);
  const safeId = params.id.replace(/[^a-zA-Z0-9_-]/g, '_');
  const fileName = `${safeId}-${params.qualityLabel.replace(/[^a-zA-Z0-9]/g, '') || 'mp4'}.mp4`;
  const dir = getVipVaultDir();
  const destFile = new File(dir, fileName);
  try {
    await recoverPendingPromotion(destFile);
  } catch {
    /* let hasExistingValid / promote surface recovery state safely */
  }
  // Stage transfers into `<dest>.part` and promote only after validation so
  // an aborted, corrupt, or truncated transfer never destroys an existing valid
  // VIP download.
  const partFile = new File(dir, `${fileName}.part`);
  const hasExistingValid =
    previous?.status === 'completed' &&
    previous.localUri === destFile.uri &&
    destFile.exists;

  try {
    if (partFile.exists) partFile.delete();
  } catch {
    /* ignore stale partial cleanup error */
  }

  const pending: VipDownloadEntry = {
    id: params.id,
    title: params.title,
    thumbUrl: params.thumbUrl,
    qualityLabel: params.qualityLabel,
    durationLabel: params.durationLabel,
    localUri: destFile.uri,
    sizeBytes: hasExistingValid ? previous.sizeBytes : 0,
    status: 'downloading',
    createdAt: Date.now(),
  };

  if (!hasExistingValid) {
    await persist([pending, ...current.filter((item) => item.id !== params.id)]);
  }

  let reportedTotal = 0;
  try {
    // Large VIP MP4s download over parallel range requests when the host
    // honours them — the same multi-connection speedup the main downloads
    // get. Small files and range-hostile hosts keep the single-stream path.
    const probe = await probeRangeSupport(
      params.mp4Url,
      params.headers ?? {},
      params.signal,
    );
    if (probe.supported && probe.totalSize >= RANGED_MIN_FILE_BYTES) {
      reportedTotal = probe.totalSize;
      await downloadFileRanged(params.mp4Url, partFile, {
        headers: params.headers,
        totalSize: probe.totalSize,
        signal: params.signal,
      });
    } else {
      await File.downloadFileAsync(params.mp4Url, partFile, {
        headers: params.headers,
        idempotent: true,
        signal: params.signal,
        onProgress: ({ totalBytes }) => {
          if (totalBytes > 0) reportedTotal = totalBytes;
        },
      });
    }
    const { fileSize } = await validateMediaFileWithHandle(partFile, {
      minBytes: VIP_MIN_FILE_BYTES,
      reportedTotal,
      signal: params.signal,
    });
    if (params.signal?.aborted) {
      throw new Error('Download cancelled');
    }
    await promoteValidatedPartFile(partFile, destFile);
    const completed: VipDownloadEntry = {
      ...pending,
      localUri: destFile.uri,
      sizeBytes: fileSize,
      status: 'completed',
    };
    const latest = await listVipDownloads();
    await persist([completed, ...latest.filter((item) => item.id !== params.id)]);
    return completed;
  } catch (err) {
    try {
      if (partFile.exists) partFile.delete();
    } catch {
      /* ignore failed partial cleanup */
    }
    const latest = await listVipDownloads();
    if (hasExistingValid && previous) {
      await persist([previous, ...latest.filter((item) => item.id !== params.id)]);
    } else {
      const failed: VipDownloadEntry = {
        ...pending,
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : 'Download failed',
      };
      await persist([failed, ...latest.filter((item) => item.id !== params.id)]);
    }
    throw err;
  }
}

export async function deleteVipDownload(id: string): Promise<void> {
  const current = await listVipDownloads();
  const target = current.find((item) => item.id === id);
  if (target?.localUri) {
    try {
      const f = new File(target.localUri);
      if (f.exists) f.delete();
    } catch {
      /* ignore */
    }
  }
  await persist(current.filter((item) => item.id !== id));
}
