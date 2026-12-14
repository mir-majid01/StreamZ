import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  setDoc,
  startAfter,
  updateDoc,
  writeBatch,
} from '@react-native-firebase/firestore';
import { currentUserUid, ensureFirebase } from '@/src/firebase/init';
import { getTitle, type MediaItem } from '@/src/types';

export interface AiSourceCitation {
  title: string;
  url: string;
  provider: 'tmdb' | 'tvmaze' | 'wikipedia';
  snippet: string;
  verified: boolean;
}

export type AiMessageStatus = 'complete' | 'streaming' | 'error' | 'cancelled';

export interface StoredAiMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  updatedAt?: number;
  status: AiMessageStatus;
  model?: string;
  reasoningSummary?: string;
  sources?: AiSourceCitation[];
  matches?: MediaItem[];
  hasImage?: boolean;
  imageLabel?: string;
  errorCode?: string;
  requestId?: string;
  edited?: boolean;
}

export interface AiConversationSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  model: string;
  messageCount: number;
  lastMessagePreview: string;
}

const MAX_TITLE = 120;
const MAX_PREVIEW = 280;
const MAX_CONTENT = 38_000;

const sanitizeString = (raw: string | undefined, max: number): string =>
  (raw ?? '').trim().slice(0, max);

const safeId = (prefix: string): string =>
  `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;

function getUserConversationsCol(uid: string) {
  return collection(getFirestore(), 'users', uid, 'aiConversations');
}

function getMessagesCol(uid: string, convId: string) {
  return collection(getFirestore(), 'users', uid, 'aiConversations', convId, 'messages');
}

export function deriveConversationTitle(firstUserPrompt: string): string {
  const clean = firstUserPrompt.replace(/\s+/g, ' ').trim();
  if (!clean) return 'New Conversation';
  return clean.length > 48 ? `${clean.slice(0, 45)}…` : clean;
}

export async function listAiConversations(
  pageSize = 25,
  cursorDoc?: unknown,
): Promise<{
  items: AiConversationSummary[];
  lastDoc: unknown;
  hasMore: boolean;
}> {
  if (!ensureFirebase()) return { items: [], lastDoc: null, hasMore: false };
  const uid = currentUserUid();
  if (!uid) return { items: [], lastDoc: null, hasMore: false };

  try {
    const col = getUserConversationsCol(uid);
    const q = cursorDoc
      ? query(col, orderBy('updatedAt', 'desc'), startAfter(cursorDoc), limit(pageSize))
      : query(col, orderBy('updatedAt', 'desc'), limit(pageSize));
    const snap = await getDocs(q);
    const items: AiConversationSummary[] = snap.docs.map((d) => {
      const data = d.data() as Partial<AiConversationSummary>;
      return {
        id: d.id,
        title: typeof data.title === 'string' && data.title.trim() ? data.title : 'Conversation',
        createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        model: typeof data.model === 'string' ? data.model : '',
        messageCount: typeof data.messageCount === 'number' ? data.messageCount : 0,
        lastMessagePreview:
          typeof data.lastMessagePreview === 'string' ? data.lastMessagePreview : '',
      };
    });
    const lastDoc = snap.docs.length > 0 ? snap.docs[snap.docs.length - 1] : null;
    return { items, lastDoc, hasMore: snap.docs.length === pageSize };
  } catch {
    return { items: [], lastDoc: null, hasMore: false };
  }
}

export async function createAiConversation(
  title: string,
  model: string,
): Promise<AiConversationSummary | null> {
  if (!ensureFirebase()) return null;
  const uid = currentUserUid();
  if (!uid) return null;
  const id = safeId('conv');
  const now = Date.now();
  const record: AiConversationSummary = {
    id,
    title: sanitizeString(title, MAX_TITLE) || 'New Conversation',
    createdAt: now,
    updatedAt: now,
    model: sanitizeString(model, 120),
    messageCount: 0,
    lastMessagePreview: '',
  };
  try {
    await setDoc(doc(getUserConversationsCol(uid), id), {
      title: record.title,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      model: record.model,
      messageCount: record.messageCount,
      lastMessagePreview: record.lastMessagePreview,
    });
    return record;
  } catch {
    return null;
  }
}

export async function renameAiConversation(convId: string, title: string): Promise<boolean> {
  if (!ensureFirebase() || !convId) return false;
  const uid = currentUserUid();
  if (!uid) return false;
  const cleanTitle = sanitizeString(title, MAX_TITLE);
  if (!cleanTitle) return false;
  try {
    await updateDoc(doc(getUserConversationsCol(uid), convId), {
      title: cleanTitle,
      updatedAt: Date.now(),
    });
    return true;
  } catch {
    return false;
  }
}

export async function deleteAiConversation(convId: string): Promise<boolean> {
  if (!ensureFirebase() || !convId) return false;
  const uid = currentUserUid();
  if (!uid) return false;
  try {
    const db = getFirestore();
    const msgsSnap = await getDocs(query(getMessagesCol(uid, convId), limit(400)));
    if (msgsSnap.docs.length > 0) {
      const batch = writeBatch(db);
      for (const m of msgsSnap.docs) batch.delete(m.ref);
      batch.delete(doc(getUserConversationsCol(uid), convId));
      await batch.commit();
    } else {
      await deleteDoc(doc(getUserConversationsCol(uid), convId));
    }
    return true;
  } catch {
    return false;
  }
}

export async function loadAiMessages(
  convId: string,
  pageSize = 60,
): Promise<StoredAiMessage[]> {
  if (!ensureFirebase() || !convId) return [];
  const uid = currentUserUid();
  if (!uid) return [];
  try {
    const snap = await getDocs(
      query(getMessagesCol(uid, convId), orderBy('createdAt', 'asc'), limit(pageSize)),
    );
    return snap.docs.map((d) => {
      const data = d.data() as Partial<StoredAiMessage>;
      return {
        id: d.id,
        role: data.role === 'user' ? 'user' : 'assistant',
        content: typeof data.content === 'string' ? data.content : '',
        createdAt: typeof data.createdAt === 'number' ? data.createdAt : Date.now(),
        ...(typeof data.updatedAt === 'number' ? { updatedAt: data.updatedAt } : {}),
        status:
          data.status === 'streaming' || data.status === 'error' || data.status === 'cancelled'
            ? data.status
            : 'complete',
        ...(typeof data.model === 'string' ? { model: data.model } : {}),
        ...(typeof data.reasoningSummary === 'string'
          ? { reasoningSummary: data.reasoningSummary }
          : {}),
        ...(Array.isArray(data.sources) ? { sources: data.sources } : {}),
        ...(Array.isArray(data.matches) ? { matches: data.matches } : {}),
        ...(data.hasImage ? { hasImage: true } : {}),
        ...(typeof data.imageLabel === 'string' ? { imageLabel: data.imageLabel } : {}),
        ...(typeof data.errorCode === 'string' ? { errorCode: data.errorCode } : {}),
        ...(typeof data.requestId === 'string' ? { requestId: data.requestId } : {}),
        ...(data.edited ? { edited: true } : {}),
      };
    });
  } catch {
    return [];
  }
}

export async function upsertAiMessage(
  convId: string,
  message: StoredAiMessage,
  summaryUpdate?: { title?: string; model?: string; messageCount?: number },
): Promise<void> {
  if (!ensureFirebase() || !convId) return;
  const uid = currentUserUid();
  if (!uid) return;
  try {
    const cleanMatches = (message.matches ?? []).slice(0, 5).map((m) => {
      const display = getTitle(m);
      const releaseDate = 'release_date' in m ? (m.release_date ?? '') : '';
      const firstAirDate = 'first_air_date' in m ? (m.first_air_date ?? '') : '';
      return {
        id: m.id,
        media_type: m.media_type === 'tv' ? 'tv' : 'movie',
        title: display,
        name: display,
        poster_path: m.poster_path ?? null,
        release_date: releaseDate,
        first_air_date: firstAirDate,
        vote_average: typeof m.vote_average === 'number' ? m.vote_average : 0,
      };
    });
    const cleanSources = (message.sources ?? []).slice(0, 8).map((s) => ({
      title: sanitizeString(s.title, 120),
      url: /^https:\/\//i.test(s.url) ? s.url.slice(0, 400) : '',
      provider: s.provider,
      snippet: sanitizeString(s.snippet, 300),
      verified: Boolean(s.verified),
    })).filter((s) => s.url);

    const payload: Record<string, unknown> = {
      role: message.role,
      content: sanitizeString(message.content, MAX_CONTENT),
      createdAt: message.createdAt,
      updatedAt: message.updatedAt ?? Date.now(),
      status: message.status,
      ...(message.model ? { model: sanitizeString(message.model, 120) } : {}),
      ...(message.reasoningSummary
        ? { reasoningSummary: sanitizeString(message.reasoningSummary, 2000) }
        : {}),
      ...(cleanSources.length ? { sources: cleanSources } : {}),
      ...(cleanMatches.length ? { matches: cleanMatches } : {}),
      ...(message.hasImage ? { hasImage: true } : {}),
      ...(message.imageLabel ? { imageLabel: sanitizeString(message.imageLabel, 120) } : {}),
      ...(message.errorCode ? { errorCode: sanitizeString(message.errorCode, 60) } : {}),
      ...(message.requestId ? { requestId: sanitizeString(message.requestId, 80) } : {}),
      ...(message.edited ? { edited: true } : {}),
    };

    await setDoc(doc(getMessagesCol(uid, convId), message.id), payload);

    const convPatch: Record<string, unknown> = {
      updatedAt: Date.now(),
      lastMessagePreview: sanitizeString(message.content, MAX_PREVIEW),
    };
    if (summaryUpdate?.title) convPatch.title = sanitizeString(summaryUpdate.title, MAX_TITLE);
    if (summaryUpdate?.model) convPatch.model = sanitizeString(summaryUpdate.model, 120);
    if (typeof summaryUpdate?.messageCount === 'number') {
      convPatch.messageCount = Math.max(0, Math.min(500, summaryUpdate.messageCount));
    }
    await updateDoc(doc(getUserConversationsCol(uid), convId), convPatch).catch(() => undefined);
  } catch {
    // Non-fatal: keep local UI responsive even when offline.
  }
}

export async function deleteAiMessage(convId: string, messageId: string): Promise<void> {
  if (!ensureFirebase() || !convId || !messageId) return;
  const uid = currentUserUid();
  if (!uid) return;
  await deleteDoc(doc(getMessagesCol(uid, convId), messageId)).catch(() => undefined);
}

export async function truncateAiMessagesFrom(
  convId: string,
  messageIdsToDelete: string[],
): Promise<void> {
  if (!ensureFirebase() || !convId || messageIdsToDelete.length === 0) return;
  const uid = currentUserUid();
  if (!uid) return;
  try {
    const batch = writeBatch(getFirestore());
    for (const id of messageIdsToDelete) {
      batch.delete(doc(getMessagesCol(uid, convId), id));
    }
    await batch.commit();
  } catch {
    // Best-effort Firestore cleanup.
  }
}

export const createMessageId = (): string => safeId('msg');
