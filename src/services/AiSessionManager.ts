import {
  createAiConversation,
  deriveConversationTitle,
  truncateAiMessagesFrom,
  upsertAiMessage,
  type StoredAiMessage,
} from '@/src/services/AiConversationStore';
import {
  AiServiceError,
  streamMovieAi,
  type ResearchStageEvent,
} from '@/src/services/MovieAiService';
import type { AiAppContext } from '@/src/utils/aiContext';
import type { AutoAiPlan } from '@/src/utils/aiPolicy';
import { currentUserUid } from '@/src/firebase/init';

export const AI_WELCOME_MESSAGE: StoredAiMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Ask me what to watch tonight, where a title streams, release dates, cast & watch order, poster analysis, or anything about StreamZ.',
  createdAt: 0,
  status: 'complete',
};

export interface AiSessionSnapshot {
  conversationId: string | null;
  conversationTitle: string;
  messages: StoredAiMessage[];
  sending: boolean;
  liveStages: ResearchStageEvent[];
  lastPlan: AutoAiPlan | null;
  activeSessionKey: number;
}

type Listener = (snapshot: AiSessionSnapshot) => void;

const listeners = new Set<Listener>();

let state: AiSessionSnapshot = {
  conversationId: null,
  conversationTitle: 'New Conversation',
  messages: [AI_WELCOME_MESSAGE],
  sending: false,
  liveStages: [],
  lastPlan: null,
  activeSessionKey: 1,
};

const activeAbortControllers = new Set<AbortController>();
let activeAbortController: AbortController | null = null;
let activeRequestToken = 0;
let activeRequestSessionKey = 0;
let nextSessionKey = 2;
let sessionOwnerUid: string | null = null;

const emptySessionState = (activeSessionKey: number): AiSessionSnapshot => ({
  conversationId: null,
  conversationTitle: 'New Conversation',
  messages: [AI_WELCOME_MESSAGE],
  sending: false,
  liveStages: [],
  lastPlan: null,
  activeSessionKey,
});

const syncOwner = (uid: string | null, shouldEmit = true): void => {
  if (sessionOwnerUid === null) {
    sessionOwnerUid = uid;
    return;
  }
  if (uid === sessionOwnerUid) return;
  sessionOwnerUid = uid;
  for (const ctrl of activeAbortControllers) {
    ctrl.abort();
  }
  activeAbortControllers.clear();
  activeAbortController = null;
  activeRequestSessionKey = 0;
  state = emptySessionState(nextSessionKey++);
  if (shouldEmit) emit();
};

const emit = () => {
  const snap: AiSessionSnapshot = {
    ...state,
    messages: state.messages,
    liveStages: state.liveStages,
  };
  for (const listener of listeners) {
    listener(snap);
  }
};

export function getAiSessionSnapshot(): AiSessionSnapshot {
  syncOwner(currentUserUid(), false);
  return state;
}

export function subscribeAiSession(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function stopActiveAiGeneration(): void {
  activeAbortController?.abort();
}

/**
 * Starts a clean visible chat without canceling any in-flight background
 * request (which finishes and persists to its own Firestore conversation).
 */
export function startNewAiSession(): void {
  syncOwner(currentUserUid(), false);
  state = emptySessionState(nextSessionKey++);
  emit();
}

export function openExistingAiSession(
  conversationId: string,
  conversationTitle: string,
  messages: StoredAiMessage[],
): void {
  syncOwner(currentUserUid(), false);
  const newKey = nextSessionKey++;
  state = {
    conversationId,
    conversationTitle,
    messages: messages.length > 0 ? messages : [AI_WELCOME_MESSAGE],
    sending: false,
    liveStages: [],
    lastPlan: null,
    activeSessionKey: newKey,
  };
  emit();
}

export function updateAiSessionTitle(conversationId: string, title: string): void {
  if (state.conversationId !== conversationId) return;
  state = { ...state, conversationTitle: title };
  emit();
}

export function removeMessageFromAiSession(msgId: string): void {
  if (msgId === 'welcome') return;
  state = { ...state, messages: state.messages.filter((m) => m.id !== msgId) };
  emit();
}

export function appendMessagesToAiSession(items: StoredAiMessage[]): void {
  state = { ...state, messages: [...state.messages, ...items] };
  emit();
}

function upsertStageInState(event: ResearchStageEvent): void {
  const idx = state.liveStages.findIndex((s) => s.stage === event.stage);
  const nextStages =
    idx === -1
      ? [...state.liveStages, event]
      : state.liveStages.map((s, i) => (i === idx ? event : s));
  state = { ...state, liveStages: nextStages };
  emit();
}

function patchMessageInState(
  msgId: string,
  updater: (msg: StoredAiMessage) => StoredAiMessage,
): void {
  state = {
    ...state,
    messages: state.messages.map((m) => (m.id === msgId ? updater(m) : m)),
  };
  emit();
}

export interface StartAiRequestInput {
  historyForModel: StoredAiMessage[];
  visibleMessages: StoredAiMessage[];
  assistantPlaceholderId: string;
  plan: AutoAiPlan;
  appContext: AiAppContext;
  userMessage?: StoredAiMessage;
  deletedMessageIds?: string[];
  imageForLastUser?: string | null;
  isFirstTurn?: boolean;
  promptTextForTitle?: string;
  onFinished?: () => void;
}

/**
 * Runs an AI request in module scope so navigating away from AiAssistantScreen
 * never stops, cancels, or resets the active generation while the app runs.
 */
export async function startAiSessionRequest(input: StartAiRequestInput): Promise<void> {
  const requestOwnerUid = currentUserUid();
  syncOwner(requestOwnerUid, false);
  if (state.sending && activeRequestSessionKey === state.activeSessionKey) {
    return;
  }

  const sessionKey = state.activeSessionKey;
  const reqToken = ++activeRequestToken;
  const controller = new AbortController();
  activeAbortControllers.add(controller);
  activeAbortController = controller;
  activeRequestSessionKey = sessionKey;

  const isSameOwner = () => currentUserUid() === requestOwnerUid;

  let convId = state.conversationId;
  const convTitle = convId
    ? state.conversationTitle
    : deriveConversationTitle(input.promptTextForTitle || 'New Conversation');

  state = {
    ...state,
    conversationTitle: convTitle,
    messages: input.visibleMessages,
    sending: true,
    liveStages: [],
    lastPlan: input.plan,
  };
  emit();

  // Create Firestore conversation in parallel instead of blocking the AI call.
  const convPromise: Promise<string | null> = convId
    ? Promise.resolve(convId)
    : createAiConversation(convTitle, input.plan.model)
        .then((created) => {
          if (!created || !isSameOwner()) return null;
          convId = created.id;
          if (state.activeSessionKey === sessionKey && !state.conversationId) {
            state = { ...state, conversationId: created.id };
            emit();
          }
          return created.id;
        })
        .catch(() => null);

  if (input.deletedMessageIds?.length) {
    void convPromise.then((id) => {
      if (id && isSameOwner()) void truncateAiMessagesFrom(id, input.deletedMessageIds!);
    });
  }
  if (input.userMessage) {
    const userMsg = input.userMessage;
    void convPromise.then((id) => {
      if (!id || !isSameOwner()) return;
      void upsertAiMessage(id, userMsg, {
        title: convTitle,
        model: input.plan.model,
        messageCount: input.historyForModel.filter((m) => m.id !== 'welcome').length,
      });
    });
  }

  const isStillAttached = () =>
    isSameOwner() && state.activeSessionKey === sessionKey && activeRequestToken === reqToken;

  let streamedText = '';
  let streamedReasoning = '';

  const apiHistory = input.historyForModel
    .filter((m) => m.id !== 'welcome' && (m.status === 'complete' || m.role === 'user'))
    .slice(-12)
    .map((m, idx, arr) => ({
      role: m.role,
      content: m.content,
      ...(m.role === 'user' && idx === arr.length - 1 && input.imageForLastUser
        ? { imageDataUrl: input.imageForLastUser }
        : {}),
    }));

  try {
    const res = await streamMovieAi(apiHistory, input.plan, {
      signal: controller.signal,
      appContext: input.appContext,
      callbacks: {
        onStage: (ev) => {
          if (isStillAttached()) upsertStageInState(ev);
        },
        onDelta: (delta) => {
          streamedText += delta;
          if (isStillAttached()) {
            patchMessageInState(input.assistantPlaceholderId, (m) => ({
              ...m,
              content: streamedText,
              status: 'streaming',
            }));
          }
        },
        onReasoning: (r) => {
          streamedReasoning += r;
        },
        onSources: (sources) => {
          if (isStillAttached()) {
            patchMessageInState(input.assistantPlaceholderId, (m) => ({
              ...m,
              sources,
            }));
          }
        },
        onMatches: (matches) => {
          if (isStillAttached()) {
            patchMessageInState(input.assistantPlaceholderId, (m) => ({
              ...m,
              matches,
            }));
          }
        },
      },
    });

    const finalMsg: StoredAiMessage = {
      id: input.assistantPlaceholderId,
      role: 'assistant',
      content: res.reply,
      createdAt: Date.now(),
      status: 'complete',
      model: res.usedModel,
      reasoningSummary: res.reasoningSummary || streamedReasoning.slice(0, 1800) || undefined,
      sources: res.sources,
      matches: res.matches,
      requestId: res.requestId,
    };

    if (isStillAttached()) {
      patchMessageInState(input.assistantPlaceholderId, () => finalMsg);
    }

    const resolvedConvId = await convPromise;
    if (resolvedConvId && isSameOwner()) {
      void upsertAiMessage(resolvedConvId, finalMsg, {
        title: convTitle,
        model: res.usedModel,
        messageCount: input.historyForModel.filter((m) => m.id !== 'welcome').length + 1,
      });
    }
  } catch (err) {
    const aiErr = err instanceof AiServiceError ? err : null;
    const isCancel = aiErr?.code === 'CANCELLED';
    const errMsg: StoredAiMessage = {
      id: input.assistantPlaceholderId,
      role: 'assistant',
      content: isCancel
        ? streamedText || 'Generation stopped.'
        : err instanceof Error
          ? err.message
          : 'Could not reach AI right now.',
      createdAt: Date.now(),
      status: isCancel ? 'cancelled' : 'error',
      errorCode: aiErr?.code ?? 'ERROR',
      requestId: aiErr?.requestId,
    };
    if (isStillAttached()) {
      patchMessageInState(input.assistantPlaceholderId, () => errMsg);
    }
    const resolvedConvId = await convPromise;
    if (resolvedConvId && isSameOwner()) {
      void upsertAiMessage(resolvedConvId, errMsg);
    }
  } finally {
    activeAbortControllers.delete(controller);
    if (activeAbortController === controller) {
      activeAbortController = null;
    }
    if (isStillAttached()) {
      state = { ...state, sending: false };
      emit();
    }
    if (isSameOwner()) {
      input.onFinished?.();
    }
  }
}

export function resetAiSessionForTest(): void {
  for (const ctrl of activeAbortControllers) {
    ctrl.abort();
  }
  activeAbortControllers.clear();
  activeAbortController = null;
  activeRequestToken = 0;
  activeRequestSessionKey = 0;
  nextSessionKey = 2;
  sessionOwnerUid = null;
  listeners.clear();
  state = emptySessionState(1);
}
