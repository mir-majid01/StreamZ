const mockCreateAiConversation = jest.fn();
const mockUpsertAiMessage = jest.fn(async (..._args: any[]) => undefined);
const mockTruncateAiMessagesFrom = jest.fn(async (..._args: any[]) => undefined);
const mockStreamMovieAi = jest.fn();
let mockUid: string | null = 'user-a';

jest.mock('@/src/firebase/init', () => ({
  currentUserUid: () => mockUid,
}));

jest.mock('@/src/services/AiConversationStore', () => ({
  createAiConversation: (...args: any[]) => mockCreateAiConversation(...args),
  deriveConversationTitle: (t: string) => t.slice(0, 32),
  truncateAiMessagesFrom: (...args: any[]) => mockTruncateAiMessagesFrom(...args),
  upsertAiMessage: (...args: any[]) => mockUpsertAiMessage(...args),
}));

jest.mock('@/src/services/MovieAiService', () => {
  class AiServiceError extends Error {
    code: string;
    status?: number;
    requestId?: string;
    constructor(message: string, code: string, status?: number, requestId?: string) {
      super(message);
      this.code = code;
      this.status = status;
      this.requestId = requestId;
    }
  }
  return {
    AiServiceError,
    streamMovieAi: (...args: any[]) => mockStreamMovieAi(...args),
  };
});

import {
  getAiSessionSnapshot,
  resetAiSessionForTest,
  startAiSessionRequest,
  startNewAiSession,
  stopActiveAiGeneration,
  subscribeAiSession,
} from '@/src/services/AiSessionManager';
import { selectAutoAiPlan } from '@/src/utils/aiPolicy';
import { buildAiAppContext } from '@/src/utils/aiContext';
import { AiServiceError } from '@/src/services/MovieAiService';

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('AiSessionManager background persistence', () => {
  beforeEach(() => {
    mockUid = 'user-a';
    resetAiSessionForTest();
    jest.clearAllMocks();
  });

  it('continues streaming after UI unsubscribes and starts LLM in parallel with Firestore create', async () => {
    const convBarrier = deferred<{ id: string }>();
    const streamBarrier = deferred<any>();
    let capturedSignal: AbortSignal | undefined;
    let capturedOnDelta: ((d: string) => void) | undefined;

    mockCreateAiConversation.mockReturnValue(convBarrier.promise);
    mockStreamMovieAi.mockImplementation(async (_history: any, _plan: any, opts: any) => {
      capturedSignal = opts.signal;
      capturedOnDelta = opts.callbacks?.onDelta;
      return streamBarrier.promise;
    });

    const userMsg = {
      id: 'u1',
      role: 'user' as const,
      content: 'Best sci-fi films?',
      createdAt: 1,
      status: 'complete' as const,
    };
    const placeholder = {
      id: 'a1',
      role: 'assistant' as const,
      content: '',
      createdAt: 2,
      status: 'streaming' as const,
    };

    const unsub = subscribeAiSession(() => {});
    const reqPromise = startAiSessionRequest({
      historyForModel: [userMsg],
      visibleMessages: [userMsg, placeholder],
      assistantPlaceholderId: 'a1',
      plan: selectAutoAiPlan(userMsg.content),
      appContext: buildAiAppContext({}),
      userMessage: userMsg,
      promptTextForTitle: userMsg.content,
    });

    // streamMovieAi started immediately even though createAiConversation has NOT resolved yet
    expect(mockStreamMovieAi).toHaveBeenCalledTimes(1);
    expect(mockCreateAiConversation).toHaveBeenCalledTimes(1);

    // Simulate navigating back (unmounting AiAssistantScreen)
    unsub();
    expect(capturedSignal?.aborted).toBe(false);

    capturedOnDelta?.('Interstellar ');
    expect(getAiSessionSnapshot().messages[1].content).toBe('Interstellar ');
    expect(getAiSessionSnapshot().sending).toBe(true);

    convBarrier.resolve({ id: 'conv-42' });
    streamBarrier.resolve({
      reply: 'Interstellar and Arrival.',
      reasoningSummary: '',
      sources: [],
      matches: [],
      usedModel: 'minimaxai/minimax-m3.1-flash',
      requestId: 'req-1',
      finishReason: 'stop',
    });
    await reqPromise;

    const snap = getAiSessionSnapshot();
    expect(snap.conversationId).toBe('conv-42');
    expect(snap.sending).toBe(false);
    expect(snap.messages[1].status).toBe('complete');
    expect(snap.messages[1].content).toBe('Interstellar and Arrival.');
    expect(mockUpsertAiMessage).toHaveBeenCalledWith(
      'conv-42',
      expect.objectContaining({ id: 'a1', content: 'Interstellar and Arrival.' }),
      expect.any(Object),
    );
  });

  it('detaches cleanly on startNewAiSession without aborting the background request or clobbering the new chat', async () => {
    const streamBarrier = deferred<any>();
    let capturedSignal: AbortSignal | undefined;

    mockCreateAiConversation.mockResolvedValue({ id: 'conv-old' });
    mockStreamMovieAi.mockImplementation(async (_history: any, _plan: any, opts: any) => {
      capturedSignal = opts.signal;
      return streamBarrier.promise;
    });

    const userMsg = {
      id: 'u1',
      role: 'user' as const,
      content: 'Old chat prompt',
      createdAt: 1,
      status: 'complete' as const,
    };
    const placeholder = {
      id: 'a1',
      role: 'assistant' as const,
      content: '',
      createdAt: 2,
      status: 'streaming' as const,
    };

    const reqPromise = startAiSessionRequest({
      historyForModel: [userMsg],
      visibleMessages: [userMsg, placeholder],
      assistantPlaceholderId: 'a1',
      plan: selectAutoAiPlan(userMsg.content),
      appContext: buildAiAppContext({}),
      userMessage: userMsg,
      promptTextForTitle: userMsg.content,
    });

    startNewAiSession();
    expect(capturedSignal?.aborted).toBe(false);
    expect(getAiSessionSnapshot().conversationId).toBeNull();
    expect(getAiSessionSnapshot().messages[0].id).toBe('welcome');

    streamBarrier.resolve({
      reply: 'Finished in background.',
      reasoningSummary: '',
      sources: [],
      matches: [],
      usedModel: 'minimaxai/minimax-m3.1-flash',
      requestId: 'req-2',
      finishReason: 'stop',
    });
    await reqPromise;

    // New chat stays untouched while old reply still persisted to conv-old
    expect(getAiSessionSnapshot().messages[0].id).toBe('welcome');
    expect(getAiSessionSnapshot().conversationId).toBeNull();
    expect(mockUpsertAiMessage).toHaveBeenCalledWith(
      'conv-old',
      expect.objectContaining({ id: 'a1', content: 'Finished in background.' }),
      expect.any(Object),
    );
  });

  it('aborts cleanly only on explicit stopActiveAiGeneration', async () => {
    mockCreateAiConversation.mockResolvedValue({ id: 'conv-stop' });
    mockStreamMovieAi.mockImplementation(
      (_h: any, _p: any, opts: any) =>
        new Promise((_res, rej) => {
          opts.signal.addEventListener('abort', () => {
            rej(new AiServiceError('Generation stopped.', 'CANCELLED'));
          });
        }),
    );

    const userMsg = {
      id: 'u1',
      role: 'user' as const,
      content: 'Long query',
      createdAt: 1,
      status: 'complete' as const,
    };
    const placeholder = {
      id: 'a1',
      role: 'assistant' as const,
      content: '',
      createdAt: 2,
      status: 'streaming' as const,
    };

    const reqPromise = startAiSessionRequest({
      historyForModel: [userMsg],
      visibleMessages: [userMsg, placeholder],
      assistantPlaceholderId: 'a1',
      plan: selectAutoAiPlan(userMsg.content),
      appContext: buildAiAppContext({}),
      userMessage: userMsg,
      promptTextForTitle: userMsg.content,
    });

    stopActiveAiGeneration();
    await reqPromise;

    expect(getAiSessionSnapshot().sending).toBe(false);
    expect(getAiSessionSnapshot().messages[1].status).toBe('cancelled');
  });

  it('aborts active and detached requests and resets state on account switch', async () => {
    const convA = deferred<{ id: string }>();
    const streamA1 = deferred<any>();
    const streamA2 = deferred<any>();
    const signals: AbortSignal[] = [];

    mockCreateAiConversation.mockReturnValue(convA.promise);
    mockStreamMovieAi
      .mockImplementationOnce(async (_h: any, _p: any, opts: any) => {
        signals.push(opts.signal);
        return streamA1.promise;
      })
      .mockImplementationOnce(async (_h: any, _p: any, opts: any) => {
        signals.push(opts.signal);
        return streamA2.promise;
      });

    const userMsg = {
      id: 'ua1',
      role: 'user' as const,
      content: 'User A private query',
      createdAt: 1,
      status: 'complete' as const,
    };
    const p1 = { id: 'aa1', role: 'assistant' as const, content: '', createdAt: 2, status: 'streaming' as const };
    const p2 = { id: 'aa2', role: 'assistant' as const, content: '', createdAt: 3, status: 'streaming' as const };

    const req1 = startAiSessionRequest({
      historyForModel: [userMsg],
      visibleMessages: [userMsg, p1],
      assistantPlaceholderId: 'aa1',
      plan: selectAutoAiPlan(userMsg.content),
      appContext: buildAiAppContext({}),
      userMessage: userMsg,
    });
    startNewAiSession();
    const req2 = startAiSessionRequest({
      historyForModel: [userMsg],
      visibleMessages: [userMsg, p2],
      assistantPlaceholderId: 'aa2',
      plan: selectAutoAiPlan(userMsg.content),
      appContext: buildAiAppContext({}),
    });

    // Switch account to user-b
    mockUid = 'user-b';
    const bSnap = getAiSessionSnapshot();
    expect(bSnap.conversationId).toBeNull();
    expect(bSnap.sending).toBe(false);
    expect(bSnap.messages).toHaveLength(1);
    expect(bSnap.messages[0].id).toBe('welcome');
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(true);

    // Late resolution from user-a must neither contaminate user-b UI nor persist
    convA.resolve({ id: 'conv-user-a' });
    streamA1.resolve({ reply: 'User A secret', reasoningSummary: '', sources: [], matches: [], usedModel: 'm', requestId: 'r1', finishReason: 'stop' });
    streamA2.resolve({ reply: 'User A secret 2', reasoningSummary: '', sources: [], matches: [], usedModel: 'm', requestId: 'r2', finishReason: 'stop' });
    await Promise.all([req1, req2]);

    expect(getAiSessionSnapshot().conversationId).toBeNull();
    expect(getAiSessionSnapshot().messages).toHaveLength(1);
    expect(mockUpsertAiMessage).not.toHaveBeenCalled();
  });
});
