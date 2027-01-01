import { File } from 'expo-file-system';
import {
  MAX_IMAGE_BYTES,
  validateImageDataUrl,
} from '@/src/services/MovieAiService';

export interface PickedAiImage {
  dataUrl: string;
  label: string;
}

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const ALLOWED_IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export function resolvePickedImageMime(
  rawType?: string | null,
  fileName?: string | null,
): string | null {
  const cleaned = (rawType ?? '').split(';')[0].trim().toLowerCase();
  const normalized = cleaned === 'image/jpg' ? 'image/jpeg' : cleaned;
  if (ALLOWED_IMAGE_MIMES.has(normalized)) return normalized;

  const cleanName = (fileName ?? '').trim().toLowerCase();
  const dot = cleanName.lastIndexOf('.');
  if (dot >= 0 && dot < cleanName.length - 1) {
    const ext = cleanName.slice(dot + 1);
    if (ext in MIME_BY_EXT) return MIME_BY_EXT[ext];
  }
  return null;
}

/**
 * Opens the platform document/photo picker (zero extra dependencies) and
 * returns a validated JPEG/PNG/WebP base64 data URL (<= MAX_IMAGE_BYTES),
 * or `null` if the user canceled.
 */
export async function pickDeviceImageAsDataUrl(): Promise<PickedAiImage | null> {
  const picked = await File.pickFileAsync({
    mimeTypes: ['image/*'],
    multipleFiles: false,
  });
  if (picked.canceled || !picked.result) {
    return null;
  }

  const file = picked.result;
  const mime = resolvePickedImageMime(file.type, file.name);
  if (!mime) {
    throw new Error('Unsupported image format. Please choose a JPEG, PNG, or WebP image.');
  }

  if (typeof file.size === 'number') {
    if (file.size === 0) {
      throw new Error('Selected image appears to be empty.');
    }
    if (file.size > MAX_IMAGE_BYTES) {
      throw new Error('Image is too large (max 1.5 MB). Choose a smaller photo or screenshot.');
    }
  }

  const base64 = await file.base64();
  const dataUrl = validateImageDataUrl(`data:${mime};base64,${base64}`);
  if (!dataUrl) {
    throw new Error('Invalid or oversized image (JPEG, PNG, or WebP, max 1.5 MB).');
  }

  const rawLabel = (file.name ?? '').trim();
  return {
    dataUrl,
    label: rawLabel ? rawLabel.slice(0, 32) : 'Attached image',
  };
}
