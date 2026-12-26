import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  TextInput,
  View,
  Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Brain,
  Check,
  ChevronDown,
  Cpu,
  Edit3,
  ExternalLink,
  History,
  ImagePlus,
  KeyRound,
  MessageSquarePlus,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  Share2,
  Sparkles,
  Square,
  Trash2,
  X,
} from 'lucide-react-native';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import { AiMarkdown } from '@/src/components/ai/AiMarkdown';
import { AiResearchIndicator } from '@/src/components/ai/AiResearchIndicator';
import {
  AiServiceError,
  clearPersonalNvidiaApiKey,
  DEFAULT_AI_PREFS,
  fetchImageAsDataUrl,
  fetchLiveNvidiaModels,
  getAiPreferences,
  getSavedNvidiaApiKey,
  getSharedAiStatus,
  isValidNvidiaKeyFormat,
  NVIDIA_MODELS,
  saveAiPreferences,
  saveNvidiaApiKey,
  streamMovieAi,
  type AiPreferences,
  type NvidiaModelOption,
  type ReasoningEffort,
  type ResearchStageEvent,
} from '@/src/services/MovieAiService';
import {
  createAiConversation,
  createMessageId,
  deleteAiConversation,
  deleteAiMessage,
  deriveConversationTitle,
  listAiConversations,
  loadAiMessages,
  renameAiConversation,
  truncateAiMessagesFrom,
  upsertAiMessage,
  type AiConversationSummary,
  type StoredAiMessage,
} from '@/src/services/AiConversationStore';
import {
  buildAiAppContext,
  fetchTrendingContextSummary,
  summarizeContextBadges,
} from '@/src/utils/aiContext';
import { useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import { useContinueWatching } from '@/src/hooks/useContinueWatching';
import { useMyList } from '@/src/hooks/useMyList';
import { useFinishedMovies } from '@/src/hooks/useFinishedMovies';
import { useWatchHistory } from '@/src/hooks/useWatchHistory';
import { useDownloads } from '@/src/hooks/useDownloads';
import { usePlaybackSettings } from '@/src/hooks/usePlaybackSettings';
import { useAudioSettings } from '@/src/hooks/useAudioSettings';
import { useSubtitleSettings } from '@/src/hooks/useSubtitleSettings';
import { useDeviceKind } from '@/src/hooks/useDeviceKind';
import { getTitle, type MediaItem } from '@/src/types';
import type { RootStackScreenProps } from '@/src/navigation/types';

const SUGGESTIONS = [
  'What is trending right now that I should watch tonight?',
  'Recommend something based on my Watchlist & history',
  'What is today’s date and what releases are coming soon?',
  'How do I switch Hindi dub or use Downloads only mode?',
];

const EFFORT_OPTIONS: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_TOKEN_OPTIONS: Array<1024 | 2048 | 4096> = [1024, 2048, 4096];
const TEMP_OPTIONS = [
  { label: 'Precise', value: 0.2 },
  { label: 'Balanced', value: 0.6 },
  { label: 'Creative', value: 0.9 },
];

const WELCOME_MESSAGE: StoredAiMessage = {
  id: 'welcome',
  role: 'assistant',
  content:
    'Hey! I am **StreamZ AI** with live date/time awareness, real-time trending data, your non-private StreamZ library (Continue Watching, My List, Finished & Downloads), and full app knowledge. Ask me what to watch tonight, check release dates, analyze a poster, or get help with any StreamZ feature.',
  createdAt: 0,
  status: 'complete',
};

const formatRelativeTime = (ts: number): string => {
  if (!ts) return '';
  const diffMin = Math.floor((Date.now() - ts) / 60_000);
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.floor(diffMin / 60);
  if (diffH < 24) return `${diffH}h ago`;
  return new Date(ts).toLocaleDateString();
};

export const AiAssistantScreen = ({
  navigation,
}: RootStackScreenProps<'AiAssistant'>) => {
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<StoredAiMessage>>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const activeRequestLockRef = useRef(false);
  const nearBottomRef = useRef(true);

  const { region } = useCatalogRegion();
  const deviceKind = useDeviceKind();
  const { entries: continueWatchingEntries } = useContinueWatching();
  const { items: myListItems } = useMyList();
  const { entries: finishedEntries } = useFinishedMovies();
  const { entries: watchHistoryEntries } = useWatchHistory();
  const { jobs: downloadJobs } = useDownloads();
  const { offlineMode } = usePlaybackSettings();
  const { settings: audioSettings } = useAudioSettings();
  const { settings: subtitleSettings } = useSubtitleSettings();
  const [trendingCtx, setTrendingCtx] = useState<{ movies: string[]; tv: string[] }>({
    movies: [],
    tv: [],
  });

  const [conversationId, setConversationId] = useState<string | null>(null);
  const [conversationTitle, setConversationTitle] = useState('New Conversation');
  const [messages, setMessages] = useState<StoredAiMessage[]>([WELCOME_MESSAGE]);

  const [input, setInput] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);

  // Android edge-to-edge keyboard height tracking (adjustResize does not shrink edge-to-edge windows).
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // Attached image state (for native MiniMax M3.1 Flash vision/OCR).
  const [attachedImageDataUrl, setAttachedImageDataUrl] = useState<string | null>(null);
  const [attachedImageLabel, setAttachedImageLabel] = useState('');
  const [imageModalOpen, setImageModalOpen] = useState(false);
  const [imageUrlDraft, setImageUrlDraft] = useState('');
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);

  // Real research stages animation state.
  const [liveStages, setLiveStages] = useState<ResearchStageEvent[]>([]);
  const [stagesExpanded, setStagesExpanded] = useState(false);

  // Keys, models & thinking config.
  const [prefs, setPrefs] = useState<AiPreferences>(DEFAULT_AI_PREFS);
  const [models, setModels] = useState<NvidiaModelOption[]>(NVIDIA_MODELS);
  const [refreshingModels, setRefreshingModels] = useState(false);
  const [configModalOpen, setConfigModalOpen] = useState(false);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [keyError, setKeyError] = useState<string | null>(null);
  const [hasPersonalKey, setHasPersonalKey] = useState(false);
  const [sharedKeyActive, setSharedKeyActive] = useState(false);

  // History modal state.
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [conversations, setConversations] = useState<AiConversationSummary[]>([]);
  const [historyCursor, setHistoryCursor] = useState<unknown>(null);
  const [historyHasMore, setHistoryHasMore] = useState(false);
  const [renameTarget, setRenameTarget] = useState<AiConversationSummary | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  useEffect(() => {
    void Promise.all([
      getSavedNvidiaApiKey(),
      getAiPreferences(),
      getSharedAiStatus(),
      fetchTrendingContextSummary(),
    ]).then(([k, savedPrefs, shared, trending]) => {
      setHasPersonalKey(Boolean(k));
      setPrefs(savedPrefs);
      setSharedKeyActive(shared.configured);
      setTrendingCtx(trending);
    });
  }, []);

  const appContext = buildAiAppContext({
    region,
    deviceKind,
    offlineMode,
    preferredAudioLanguage: audioSettings.preferredLanguage,
    subtitleRenderMode: subtitleSettings.renderMode,
    continueWatching: continueWatchingEntries,
    myList: myListItems,
    watchHistory: watchHistoryEntries,
    finished: finishedEntries,
    downloads: downloadJobs,
    trendingMovies: trendingCtx.movies,
    trendingTv: trendingCtx.tv,
  });
  const contextBadges = summarizeContextBadges(appContext);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const showSub = Keyboard.addListener('keyboardDidShow', (e) => {
      setKeyboardHeight(e.endCoordinates?.height ?? 0);
      setTimeout(() => {
        if (nearBottomRef.current) {
          listRef.current?.scrollToEnd({ animated: true });
        }
      }, 60);
    });
    const hideSub = Keyboard.addListener('keyboardDidHide', () => {
      setKeyboardHeight(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, []);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  const currentModelLabel =
    models.find((m) => m.id === prefs.model)?.label ??
    prefs.model.split('/').pop() ??
    prefs.model;

  const updatePrefs = async (patch: Partial<AiPreferences>) => {
    const next = { ...prefs, ...patch };
    setPrefs(next);
    await saveAiPreferences(next);
  };

  const refreshHistory = useCallback(async (append = false) => {
    setHistoryLoading(true);
    const res = await listAiConversations(25, append ? historyCursor : null);
    setConversations((prev) => (append ? [...prev, ...res.items] : res.items));
    setHistoryCursor(res.lastDoc);
    setHistoryHasMore(res.hasMore);
    setHistoryLoading(false);
  }, [historyCursor]);

  const openHistoryModal = () => {
    setHistoryOpen(true);
    void refreshHistory(false);
  };

  const startNewConversation = () => {
    activeAbortRef.current?.abort();
    setSending(false);
    activeRequestLockRef.current = false;
    setConversationId(null);
    setConversationTitle('New Conversation');
    setMessages([WELCOME_MESSAGE]);
    setLiveStages([]);
    setEditingMsgId(null);
    setInput('');
    setAttachedImageDataUrl(null);
    setAttachedImageLabel('');
    setHistoryOpen(false);
  };

  const openConversation = async (conv: AiConversationSummary) => {
    activeAbortRef.current?.abort();
    setSending(false);
    activeRequestLockRef.current = false;
    setHistoryOpen(false);
    setConversationId(conv.id);
    setConversationTitle(conv.title);
    const loaded = await loadAiMessages(conv.id, 80);
    setMessages(loaded.length > 0 ? loaded : [WELCOME_MESSAGE]);
    setLiveStages([]);
    setEditingMsgId(null);
    setTimeout(() => listRef.current?.scrollToEnd({ animated: false }), 80);
  };

  const handleDeleteConversation = (conv: AiConversationSummary) => {
    Alert.alert('Delete conversation?', `Remove "${conv.title}" permanently?`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => {
          void deleteAiConversation(conv.id).then((ok) => {
            if (!ok) return;
            setConversations((prev) => prev.filter((c) => c.id !== conv.id));
            if (conversationId === conv.id) startNewConversation();
          });
        },
      },
    ]);
  };

  const handleConfirmRename = async () => {
    if (!renameTarget) return;
    const clean = renameDraft.trim();
    if (!clean) return;
    const ok = await renameAiConversation(renameTarget.id, clean);
    if (ok) {
      setConversations((prev) =>
        prev.map((c) => (c.id === renameTarget.id ? { ...c, title: clean } : c)),
      );
      if (conversationId === renameTarget.id) setConversationTitle(clean);
    }
    setRenameTarget(null);
  };

  const stopGeneration = () => {
    activeAbortRef.current?.abort();
  };

  const upsertStage = (event: ResearchStageEvent) => {
    setLiveStages((prev) => {
      const idx = prev.findIndex((s) => s.stage === event.stage);
      if (idx === -1) return [...prev, event];
      const next = [...prev];
      next[idx] = event;
      return next;
    });
  };

  const runGeneration = async (
    convId: string,
    convTitle: string,
    historyForModel: StoredAiMessage[],
    assistantPlaceholderId: string,
    imageForLastUser?: string | null,
  ) => {
    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;
    activeRequestLockRef.current = true;
    setSending(true);
    setLiveStages([]);

    let streamedText = '';
    let streamedReasoning = '';

    const apiHistory = historyForModel
      .filter((m) => m.id !== 'welcome' && (m.status === 'complete' || m.role === 'user'))
      .slice(-12)
      .map((m, idx, arr) => ({
        role: m.role,
        content: m.content,
        ...(m.role === 'user' && idx === arr.length - 1 && imageForLastUser
          ? { imageDataUrl: imageForLastUser }
          : {}),
      }));

    try {
      const res = await streamMovieAi(apiHistory, prefs, {
        signal: controller.signal,
        appContext,
        callbacks: {
          onStage: upsertStage,
          onDelta: (delta) => {
            streamedText += delta;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === assistantPlaceholderId
                  ? { ...m, content: streamedText, status: 'streaming' }
                  : m,
              ),
            );
          },
          onReasoning: (r) => {
            streamedReasoning += r;
          },
          onSources: (sources) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantPlaceholderId ? { ...m, sources } : m)),
            );
          },
          onMatches: (matches) => {
            setMessages((prev) =>
              prev.map((m) => (m.id === assistantPlaceholderId ? { ...m, matches } : m)),
            );
          },
        },
      });

      const finalMsg: StoredAiMessage = {
        id: assistantPlaceholderId,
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
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantPlaceholderId ? finalMsg : m)),
      );
      if (convId) {
        void upsertAiMessage(convId, finalMsg, {
          title: convTitle,
          model: res.usedModel,
          messageCount: historyForModel.filter((m) => m.id !== 'welcome').length + 1,
        });
      }
    } catch (err) {
      const aiErr = err instanceof AiServiceError ? err : null;
      const isCancel = aiErr?.code === 'CANCELLED';
      const errMsg: StoredAiMessage = {
        id: assistantPlaceholderId,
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
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantPlaceholderId ? errMsg : m)),
      );
      if (convId) void upsertAiMessage(convId, errMsg);
    } finally {
      if (activeAbortRef.current === controller) {
        activeAbortRef.current = null;
      }
      activeRequestLockRef.current = false;
      setSending(false);
      setTimeout(() => {
        if (nearBottomRef.current) {
          listRef.current?.scrollToEnd({ animated: true });
        }
      }, 100);
    }
  };

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    const imgData = attachedImageDataUrl;
    const imgLabel = attachedImageLabel;
    if ((!clean && !imgData) || activeRequestLockRef.current || sending) return;

    const effectiveContent =
      clean || 'Identify the movie/series, visible text, or actors in this image.';

    // Ensure conversation document exists in Firestore.
    let activeConvId = conversationId;
    let activeTitle = conversationTitle;
    if (!activeConvId) {
      activeTitle = deriveConversationTitle(effectiveContent);
      setConversationTitle(activeTitle);
      const created = await createAiConversation(activeTitle, prefs.model);
      if (created) {
        activeConvId = created.id;
        setConversationId(created.id);
      }
    }

    // Handle editing an existing user message: replace it and truncate following messages.
    if (editingMsgId) {
      const idx = messages.findIndex((m) => m.id === editingMsgId);
      if (idx !== -1) {
        const deletedIds = messages
          .slice(idx + 1)
          .filter((m) => m.id !== 'welcome')
          .map((m) => m.id);
        const updatedUserMsg: StoredAiMessage = {
          ...messages[idx],
          content: effectiveContent,
          updatedAt: Date.now(),
          edited: true,
          status: 'complete',
          ...(imgData ? { hasImage: true, imageLabel: imgLabel || 'Image attached' } : {}),
        };
        const assistantPlaceholder: StoredAiMessage = {
          id: createMessageId(),
          role: 'assistant',
          content: '',
          createdAt: Date.now(),
          status: 'streaming',
        };
        const keptHistory = [...messages.slice(0, idx), updatedUserMsg];
        setMessages([...keptHistory, assistantPlaceholder]);
        setInput('');
        setEditingMsgId(null);
        setAttachedImageDataUrl(null);
        setAttachedImageLabel('');
        if (activeConvId) {
          void truncateAiMessagesFrom(activeConvId, deletedIds);
          void upsertAiMessage(activeConvId, updatedUserMsg, { title: activeTitle });
        }
        await runGeneration(
          activeConvId ?? '',
          activeTitle,
          keptHistory,
          assistantPlaceholder.id,
          imgData,
        );
        return;
      }
      setEditingMsgId(null);
    }

    const userMsg: StoredAiMessage = {
      id: createMessageId(),
      role: 'user',
      content: effectiveContent,
      createdAt: Date.now(),
      status: 'complete',
      ...(imgData ? { hasImage: true, imageLabel: imgLabel || 'Image attached' } : {}),
    };
    const assistantPlaceholder: StoredAiMessage = {
      id: createMessageId(),
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      status: 'streaming',
    };
    const nextHistory = [...messages, userMsg];
    setMessages([...nextHistory, assistantPlaceholder]);
    setInput('');
    setAttachedImageDataUrl(null);
    setAttachedImageLabel('');
    nearBottomRef.current = true;
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);

    if (activeConvId) {
      void upsertAiMessage(activeConvId, userMsg, {
        title: activeTitle,
        model: prefs.model,
        messageCount: nextHistory.filter((m) => m.id !== 'welcome').length,
      });
    }

    await runGeneration(
      activeConvId ?? '',
      activeTitle,
      nextHistory,
      assistantPlaceholder.id,
      imgData,
    );
  };

  const handleRegenerate = async (assistantMsgId: string) => {
    if (sending || activeRequestLockRef.current) return;
    const idx = messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    const preceding = messages.slice(0, idx);
    const placeholder: StoredAiMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      status: 'streaming',
    };
    setMessages([...preceding, placeholder, ...messages.slice(idx + 1)]);
    await runGeneration(conversationId ?? '', conversationTitle, preceding, assistantMsgId);
  };

  const handleEditMessage = (msg: StoredAiMessage) => {
    setEditingMsgId(msg.id);
    setInput(msg.content);
  };

  const handleDeleteMessage = (msgId: string) => {
    if (msgId === 'welcome') return;
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
    if (conversationId) void deleteAiMessage(conversationId, msgId);
  };

  const handleAttachImageUrl = async () => {
    setImageError(null);
    setImageLoading(true);
    try {
      const dataUrl = await fetchImageAsDataUrl(imageUrlDraft);
      setAttachedImageDataUrl(dataUrl);
      setAttachedImageLabel(
        imageUrlDraft.startsWith('data:')
          ? 'Attached image'
          : imageUrlDraft.trim().split('/').pop()?.slice(0, 32) || 'Attached image',
      );
      setImageUrlDraft('');
      setImageModalOpen(false);
    } catch (e) {
      setImageError(e instanceof Error ? e.message : 'Could not load image.');
    } finally {
      setImageLoading(false);
    }
  };

  const handleSaveKey = async () => {
    const clean = apiKeyDraft.trim();
    if (!isValidNvidiaKeyFormat(clean)) {
      setKeyError('Key must start with nvapi- and be at least 26 characters.');
      return;
    }
    setKeyError(null);
    await saveNvidiaApiKey(clean);
    setHasPersonalKey(Boolean(clean));
    setApiKeyDraft('');
    setKeyModalOpen(false);
  };

  const handleClearPersonalKey = async () => {
    await clearPersonalNvidiaApiKey();
    setHasPersonalKey(false);
    setApiKeyDraft('');
    setKeyError(null);
    setKeyModalOpen(false);
  };

  const handleRefreshModels = async () => {
    setRefreshingModels(true);
    const live = await fetchLiveNvidiaModels();
    setModels(live);
    setRefreshingModels(false);
  };

  const openTitle = (item: MediaItem) => {
    navigation.navigate('Detail', { item });
  };

  const keyReady = hasPersonalKey || sharedKeyActive;
  const keyBadgeText = hasPersonalKey
    ? 'Personal'
    : sharedKeyActive
      ? 'Shared'
      : 'API Key';

  // Use explicit Android keyboardHeight padding for edge-to-edge RN 0.86 windows.
  const bottomLift = Platform.OS === 'android' ? keyboardHeight : 0;

  return (
    <KeyboardAvoidingView
      style={[
        styles.container,
        {
          paddingTop: insets.top + 6,
          paddingBottom: bottomLift,
        },
      ]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      {/* Header */}
      <HStack className="items-center justify-between px-3 pb-2.5 border-b border-border">
        <HStack space="xs" className="items-center" style={{ flex: 1, marginRight: 8 }}>
          <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={styles.iconBtn}>
            <ArrowLeft size={19} color="#FFFFFF" />
          </Pressable>
          <VStack style={{ flex: 1 }}>
            <HStack space="xs" className="items-center">
              <Sparkles size={15} color="#E50914" />
              <Text size="sm" bold className="text-white" numberOfLines={1}>
                {conversationId ? conversationTitle : 'StreamZ AI'}
              </Text>
            </HStack>
            <Text size="2xs" style={{ color: '#9CA3AF' }} numberOfLines={1}>
              {currentModelLabel}
              {prefs.thinkingEnabled ? ` · Think (${prefs.reasoningEffort})` : ''}
            </Text>
          </VStack>
        </HStack>

        <HStack space="xs" className="items-center">
          <Pressable onPress={openHistoryModal} hitSlop={8} style={styles.iconBtn}>
            <History size={17} color="#E5E7EB" />
          </Pressable>
          <Pressable onPress={startNewConversation} hitSlop={8} style={styles.iconBtn}>
            <MessageSquarePlus size={17} color="#E5E7EB" />
          </Pressable>
          <Pressable
            onPress={() => {
              setApiKeyDraft('');
              setKeyError(null);
              setKeyModalOpen(true);
            }}
            style={[styles.keyBtn, keyReady && styles.keyBtnActive]}
            hitSlop={6}
          >
            <KeyRound size={12} color={keyReady ? '#34D399' : '#E50914'} />
            <Text size="2xs" bold style={{ color: keyReady ? '#34D399' : '#FFFFFF' }}>
              {keyBadgeText}
            </Text>
          </Pressable>
        </HStack>
      </HStack>

      {/* Model & Config Bar */}
      <View style={styles.modelBar}>
        <Pressable onPress={() => setConfigModalOpen(true)} style={styles.modelPill} hitSlop={4}>
          <Cpu size={12} color="#E50914" />
          <Text size="2xs" bold style={{ color: '#E5E7EB' }} numberOfLines={1}>
            {currentModelLabel}
          </Text>
          <ChevronDown size={12} color="#9CA3AF" />
        </Pressable>

        <Pressable
          onPress={() => void updatePrefs({ thinkingEnabled: !prefs.thinkingEnabled })}
          style={[styles.togglePill, prefs.thinkingEnabled && styles.togglePillActive]}
          hitSlop={4}
        >
          <Brain size={12} color={prefs.thinkingEnabled ? '#FFFFFF' : '#9CA3AF'} />
          <Text size="2xs" bold style={{ color: prefs.thinkingEnabled ? '#FFFFFF' : '#9CA3AF' }}>
            {prefs.thinkingEnabled ? `Think: ${prefs.reasoningEffort}` : 'Think: Off'}
          </Text>
        </Pressable>

        <View style={{ flex: 1, alignItems: 'flex-end' }}>
          <Text size="2xs" numberOfLines={1} style={{ color: '#6B7280' }}>
            {contextBadges.join(' · ')}
          </Text>
        </View>
      </View>

      {/* Messages */}
      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(m) => m.id}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={{ padding: 14, gap: 12, paddingBottom: 20 }}
        onScroll={(e) => {
          const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
          nearBottomRef.current =
            contentSize.height - (contentOffset.y + layoutMeasurement.height) < 120;
        }}
        scrollEventThrottle={100}
        onContentSizeChange={() => {
          if (sending && nearBottomRef.current) {
            listRef.current?.scrollToEnd({ animated: true });
          }
        }}
        renderItem={({ item, index }) => {
          const isUser = item.role === 'user';
          const isLastStreaming =
            !isUser && item.status === 'streaming' && index === messages.length - 1;
          return (
            <View style={{ alignItems: isUser ? 'flex-end' : 'flex-start' }}>
              {isLastStreaming ? (
                <View style={{ width: '100%' }}>
                  <AiResearchIndicator
                    stages={liveStages}
                    active={sending}
                    expanded={stagesExpanded}
                    onToggleExpand={() => setStagesExpanded((v) => !v)}
                  />
                </View>
              ) : null}

              <View
                style={[
                  styles.bubble,
                  isUser ? styles.userBubble : styles.aiBubble,
                  item.status === 'error' && styles.errorBubble,
                ]}
              >
                {item.hasImage ? (
                  <View style={styles.imageTag}>
                    <ImagePlus size={11} color="#FECACA" />
                    <Text size="2xs" style={{ color: '#FECACA' }}>
                      {item.imageLabel || 'Image attached'}
                    </Text>
                  </View>
                ) : null}

                {isUser ? (
                  <Text selectable size="sm" style={{ color: '#FFFFFF', lineHeight: 20 }}>
                    {item.content}
                    {item.edited ? ' (edited)' : ''}
                  </Text>
                ) : item.content ? (
                  <AiMarkdown content={item.content} />
                ) : item.status === 'streaming' ? (
                  <HStack space="xs" className="items-center">
                    <ActivityIndicator size="small" color="#E50914" />
                    <Text size="xs" style={{ color: '#9CA3AF' }}>
                      Generating response…
                    </Text>
                  </HStack>
                ) : null}
              </View>

              {/* Action Row */}
              {item.id !== 'welcome' && item.status !== 'streaming' ? (
                <HStack space="md" className="mt-1 px-1">
                  {isUser ? (
                    <Pressable onPress={() => handleEditMessage(item)} hitSlop={8}>
                      <HStack space="xs" className="items-center">
                        <Edit3 size={12} color="#9CA3AF" />
                        <Text size="2xs" style={{ color: '#9CA3AF' }}>Edit</Text>
                      </HStack>
                    </Pressable>
                  ) : (
                    <>
                      <Pressable
                        onPress={() => void Share.share({ message: item.content }).catch(() => undefined)}
                        hitSlop={8}
                      >
                        <HStack space="xs" className="items-center">
                          <Share2 size={12} color="#9CA3AF" />
                          <Text size="2xs" style={{ color: '#9CA3AF' }}>Copy/Share</Text>
                        </HStack>
                      </Pressable>
                      <Pressable onPress={() => void handleRegenerate(item.id)} hitSlop={8}>
                        <HStack space="xs" className="items-center">
                          <RotateCcw size={12} color={item.status === 'error' ? '#F87171' : '#9CA3AF'} />
                          <Text size="2xs" style={{ color: item.status === 'error' ? '#F87171' : '#9CA3AF' }}>
                            {item.status === 'error' ? 'Retry' : 'Regenerate'}
                          </Text>
                        </HStack>
                      </Pressable>
                    </>
                  )}
                  <Pressable onPress={() => handleDeleteMessage(item.id)} hitSlop={8}>
                    <Trash2 size={12} color="#6B7280" />
                  </Pressable>
                </HStack>
              ) : null}

              {/* Verified Research Sources */}
              {!isUser && item.sources && item.sources.length > 0 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  style={{ marginTop: 6, maxWidth: '100%' }}
                  contentContainerStyle={{ gap: 6 }}
                >
                  {item.sources.slice(0, 5).map((src, sIdx) => (
                    <Pressable
                      key={`${src.url}-${sIdx}`}
                      onPress={() => {
                        if (/^https:\/\//i.test(src.url)) {
                          void Linking.openURL(src.url).catch(() => undefined);
                        }
                      }}
                      style={styles.sourceChip}
                    >
                      <ExternalLink size={10} color={src.verified ? '#34D399' : '#9CA3AF'} />
                      <Text size="2xs" style={{ color: '#D1D5DB' }} numberOfLines={1}>
                        {src.provider.toUpperCase()}: {src.title.slice(0, 22)}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>
              ) : null}

              {/* Catalogue Content Cards */}
              {!isUser && item.matches && item.matches.length > 0 ? (
                <VStack space="xs" style={{ width: '100%', marginTop: 8 }}>
                  {item.matches.map((media) => {
                    const poster = media.poster_path
                      ? `https://image.tmdb.org/t/p/w185${media.poster_path}`
                      : null;
                    const yr = (
                      ('release_date' in media ? media.release_date : undefined) ||
                      ('first_air_date' in media ? media.first_air_date : undefined) ||
                      ''
                    ).slice(0, 4);
                    return (
                      <Pressable
                        key={`${media.media_type ?? 'movie'}-${media.id}`}
                        onPress={() => openTitle(media)}
                        style={styles.matchCard}
                      >
                        {poster ? (
                          <Image source={{ uri: poster }} style={styles.matchPoster} />
                        ) : (
                          <View style={[styles.matchPoster, styles.centered]}>
                            <Play size={16} color="#E50914" />
                          </View>
                        )}
                        <VStack style={{ flex: 1 }}>
                          <Text size="sm" bold numberOfLines={1} className="text-white">
                            {getTitle(media)}
                          </Text>
                          <Text size="2xs" style={{ color: '#9CA3AF' }}>
                            {media.media_type === 'tv' ? 'Series / Show' : 'Movie'}
                            {yr ? ` · ${yr}` : ''}
                            {media.vote_average ? ` · ★ ${media.vote_average.toFixed(1)}` : ''}
                          </Text>
                        </VStack>
                        <View style={styles.watchPill}>
                          <Play size={12} color="#FFFFFF" fill="#FFFFFF" />
                          <Text size="2xs" bold className="text-white">
                            Open
                          </Text>
                        </View>
                      </Pressable>
                    );
                  })}
                </VStack>
              ) : null}
            </View>
          );
        }}
        ListFooterComponent={
          messages.length <= 1 ? (
            <VStack space="xs" className="mt-2">
              <Text size="2xs" bold style={{ color: '#9CA3AF', letterSpacing: 1 }}>
                TRY ASKING
              </Text>
              {SUGGESTIONS.map((s) => (
                <Pressable key={s} onPress={() => void sendPrompt(s)} style={styles.suggestionRow}>
                  <Text size="xs" style={{ color: '#E5E7EB' }}>
                    {s}
                  </Text>
                </Pressable>
              ))}
            </VStack>
          ) : null
        }
      />

      {/* Editing / Attachment Preview Strips */}
      {editingMsgId ? (
        <View style={styles.stripBar}>
          <Text size="2xs" style={{ color: '#FCD34D', flex: 1 }}>
            Editing message — sending will regenerate from this point.
          </Text>
          <Pressable
            onPress={() => {
              setEditingMsgId(null);
              setInput('');
            }}
            hitSlop={8}
          >
            <X size={15} color="#9CA3AF" />
          </Pressable>
        </View>
      ) : null}

      {attachedImageDataUrl ? (
        <View style={styles.attachPreview}>
          <Image source={{ uri: attachedImageDataUrl }} style={styles.previewThumb} />
          <VStack style={{ flex: 1 }}>
            <Text size="2xs" bold className="text-white" numberOfLines={1}>
              {attachedImageLabel || 'Image ready'}
            </Text>
            <Text size="2xs" style={{ color: '#9CA3AF' }}>
              Analyzed natively via MiniMax vision
            </Text>
          </VStack>
          <Pressable
            onPress={() => {
              setAttachedImageDataUrl(null);
              setAttachedImageLabel('');
            }}
            hitSlop={8}
          >
            <X size={16} color="#F87171" />
          </Pressable>
        </View>
      ) : null}

      {/* Composer */}
      <View
        style={[
          styles.inputBar,
          { paddingBottom: keyboardHeight > 0 ? 10 : Math.max(insets.bottom, 10) },
        ]}
      >
        <Pressable
          onPress={() => {
            setImageError(null);
            setImageModalOpen(true);
          }}
          hitSlop={6}
          style={styles.attachBtn}
        >
          <ImagePlus size={19} color={attachedImageDataUrl ? '#E50914' : '#9CA3AF'} />
        </Pressable>
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder="Ask about any movie, actor, episode…"
          placeholderTextColor="#6B7280"
          style={styles.textInput}
          multiline
          textAlignVertical="top"
          scrollEnabled
          maxLength={2000}
          onFocus={() => {
            setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 140);
          }}
        />
        {sending ? (
          <Pressable onPress={stopGeneration} style={styles.stopBtn}>
            <Square size={15} color="#FFFFFF" fill="#FFFFFF" />
          </Pressable>
        ) : (
          <Pressable
            onPress={() => void sendPrompt(input)}
            disabled={!input.trim() && !attachedImageDataUrl}
            style={[
              styles.sendBtn,
              !input.trim() && !attachedImageDataUrl && { opacity: 0.45 },
            ]}
          >
            <Send size={17} color="#FFFFFF" />
          </Pressable>
        )}
      </View>

      {/* Model & Thinking Config Modal */}
      <Modal
        visible={configModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setConfigModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '84%' }]}>
            <HStack className="items-center justify-between mb-2">
              <Text size="md" bold className="text-white">
                Model & Thinking Config
              </Text>
              <HStack space="sm" className="items-center">
                <Pressable
                  onPress={() => void handleRefreshModels()}
                  disabled={refreshingModels}
                  hitSlop={8}
                >
                  {refreshingModels ? (
                    <ActivityIndicator size="small" color="#E50914" />
                  ) : (
                    <RefreshCw size={15} color="#9CA3AF" />
                  )}
                </Pressable>
                <Pressable onPress={() => setConfigModalOpen(false)} hitSlop={8}>
                  <X size={20} color="#9CA3AF" />
                </Pressable>
              </HStack>
            </HStack>

            <ScrollView showsVerticalScrollIndicator={false}>
              <VStack space="sm">
                <View style={styles.configRow}>
                  <VStack style={{ flex: 1 }}>
                    <Text size="xs" bold className="text-white">Deep Thinking / Reasoning</Text>
                    <Text size="2xs" style={{ color: '#9CA3AF' }}>
                      Controls MiniMax thinking budget in real API requests
                    </Text>
                  </VStack>
                  <Switch
                    value={prefs.thinkingEnabled}
                    onValueChange={(v) => void updatePrefs({ thinkingEnabled: v })}
                    trackColor={{ false: '#272734', true: '#E50914' }}
                  />
                </View>

                {prefs.thinkingEnabled ? (
                  <VStack space="xs">
                    <Text size="2xs" bold style={styles.sectionLabel}>REASONING EFFORT</Text>
                    <HStack space="xs" style={{ flexWrap: 'wrap' }}>
                      {EFFORT_OPTIONS.map((eff) => (
                        <Pressable
                          key={eff}
                          onPress={() => void updatePrefs({ reasoningEffort: eff })}
                          style={[styles.chip, prefs.reasoningEffort === eff && styles.chipActive]}
                        >
                          <Text size="2xs" bold style={{ color: '#FFFFFF' }}>{eff}</Text>
                        </Pressable>
                      ))}
                    </HStack>
                  </VStack>
                ) : null}

                <VStack space="xs">
                  <Text size="2xs" bold style={styles.sectionLabel}>MAX OUTPUT TOKENS</Text>
                  <HStack space="xs">
                    {MAX_TOKEN_OPTIONS.map((n) => (
                      <Pressable
                        key={n}
                        onPress={() => void updatePrefs({ maxTokens: n })}
                        style={[styles.chip, prefs.maxTokens === n && styles.chipActive]}
                      >
                        <Text size="2xs" bold style={{ color: '#FFFFFF' }}>{n}</Text>
                      </Pressable>
                    ))}
                  </HStack>
                </VStack>

                <VStack space="xs">
                  <Text size="2xs" bold style={styles.sectionLabel}>TEMPERATURE</Text>
                  <HStack space="xs">
                    {TEMP_OPTIONS.map((t) => (
                      <Pressable
                        key={t.label}
                        onPress={() => void updatePrefs({ temperature: t.value })}
                        style={[styles.chip, prefs.temperature === t.value && styles.chipActive]}
                      >
                        <Text size="2xs" bold style={{ color: '#FFFFFF' }}>
                          {t.label} ({t.value})
                        </Text>
                      </Pressable>
                    ))}
                  </HStack>
                </VStack>

                <View style={styles.configRow}>
                  <VStack style={{ flex: 1 }}>
                    <Text size="xs" bold className="text-white">Live Entertainment Research</Text>
                    <Text size="2xs" style={{ color: '#9CA3AF' }}>
                      Cross-checks TVMaze, Wikipedia & TMDB before answering
                    </Text>
                  </VStack>
                  <Switch
                    value={prefs.enableResearch}
                    onValueChange={(v) => void updatePrefs({ enableResearch: v })}
                    trackColor={{ false: '#272734', true: '#E50914' }}
                  />
                </View>

                <Text size="2xs" bold style={[styles.sectionLabel, { marginTop: 4 }]}>
                  NVIDIA NIM MODEL
                </Text>
                {models.map((m) => {
                  const active = m.id === prefs.model;
                  return (
                    <Pressable
                      key={m.id}
                      onPress={() => void updatePrefs({ model: m.id })}
                      style={[styles.modelOption, active && styles.modelOptionActive]}
                    >
                      <VStack style={{ flex: 1 }}>
                        <Text size="xs" bold className="text-white">{m.label}</Text>
                        <Text size="2xs" style={{ color: '#9CA3AF' }}>{m.subtitle}</Text>
                      </VStack>
                      {active ? <Check size={15} color="#E50914" /> : null}
                    </Pressable>
                  );
                })}
              </VStack>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Image URL / Data URL Attachment Modal */}
      <Modal
        visible={imageModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setImageModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalBackdrop}
        >
          <View style={styles.modalCard}>
            <HStack className="items-center justify-between mb-2">
              <Text size="md" bold className="text-white">Attach Image / Poster</Text>
              <Pressable onPress={() => setImageModalOpen(false)} hitSlop={8}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>
            <Text size="xs" style={{ color: '#9CA3AF', marginBottom: 10 }}>
              Paste an https:// image URL (JPEG, PNG, or WebP, max 1.5 MB). Analyzed natively by MiniMax M3.1 Flash vision.
            </Text>
            <TextInput
              value={imageUrlDraft}
              onChangeText={(t) => {
                setImageUrlDraft(t);
                setImageError(null);
              }}
              placeholder="https://example.com/poster.jpg"
              placeholderTextColor="#52525B"
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.keyInput}
            />
            {imageError ? (
              <Text size="2xs" style={{ color: '#F87171', marginTop: 6 }}>{imageError}</Text>
            ) : null}
            <HStack space="sm" className="mt-4 justify-end">
              <Pressable onPress={() => setImageModalOpen(false)} style={styles.cancelBtn}>
                <Text size="xs" bold style={{ color: '#9CA3AF' }}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => void handleAttachImageUrl()}
                disabled={imageLoading || !imageUrlDraft.trim()}
                style={[styles.saveBtn, (imageLoading || !imageUrlDraft.trim()) && { opacity: 0.5 }]}
              >
                {imageLoading ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Text size="xs" bold className="text-white">Attach</Text>
                )}
              </Pressable>
            </HStack>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Personal / Shared API Key Modal */}
      <Modal
        visible={keyModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setKeyModalOpen(false)}
      >
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.modalBackdrop}
        >
          <View style={styles.modalCard}>
            <HStack className="items-center justify-between mb-2">
              <Text size="md" bold className="text-white">NVIDIA API Key</Text>
              <Pressable onPress={() => setKeyModalOpen(false)} hitSlop={8}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>
            <Text size="xs" style={{ color: '#9CA3AF', marginBottom: 12 }}>
              {sharedKeyActive
                ? 'StreamZ uses the shared server key automatically. Optionally save your own nvapi-... key in Android Keystore (SecureStore) to override it on this account.'
                : 'Paste your NVIDIA NIM key (nvapi-...). Stored encrypted in Android Keystore (SecureStore) and cleared on sign-out.'}
            </Text>
            <TextInput
              value={apiKeyDraft}
              onChangeText={(t) => {
                setApiKeyDraft(t);
                setKeyError(null);
              }}
              placeholder={hasPersonalKey ? 'Saved securely (enter new key to replace)' : 'nvapi-...'}
              placeholderTextColor="#52525B"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.keyInput}
            />
            {keyError ? (
              <Text size="2xs" style={{ color: '#F87171', marginTop: 6 }}>{keyError}</Text>
            ) : null}
            <HStack space="sm" className="mt-4 justify-end">
              {hasPersonalKey ? (
                <Pressable onPress={() => void handleClearPersonalKey()} style={styles.cancelBtn}>
                  <Text size="xs" bold style={{ color: '#F87171' }}>Use Shared</Text>
                </Pressable>
              ) : null}
              <Pressable onPress={() => setKeyModalOpen(false)} style={styles.cancelBtn}>
                <Text size="xs" bold style={{ color: '#9CA3AF' }}>Cancel</Text>
              </Pressable>
              <Pressable onPress={() => void handleSaveKey()} style={styles.saveBtn}>
                <Text size="xs" bold className="text-white">Save Key</Text>
              </Pressable>
            </HStack>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* Conversation History Modal */}
      <Modal
        visible={historyOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setHistoryOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '80%' }]}>
            <HStack className="items-center justify-between mb-3">
              <Text size="md" bold className="text-white">Conversations</Text>
              <HStack space="sm" className="items-center">
                <Pressable onPress={startNewConversation} style={styles.newChatPill}>
                  <MessageSquarePlus size={13} color="#FFFFFF" />
                  <Text size="2xs" bold className="text-white">New</Text>
                </Pressable>
                <Pressable onPress={() => setHistoryOpen(false)} hitSlop={8}>
                  <X size={20} color="#9CA3AF" />
                </Pressable>
              </HStack>
            </HStack>

            {historyLoading && conversations.length === 0 ? (
              <ActivityIndicator color="#E50914" style={{ marginVertical: 24 }} />
            ) : conversations.length === 0 ? (
              <Text size="xs" style={{ color: '#9CA3AF', textAlign: 'center', marginVertical: 24 }}>
                No saved conversations yet. Start chatting to save history securely to your account.
              </Text>
            ) : (
              <ScrollView showsVerticalScrollIndicator={false}>
                <VStack space="xs">
                  {conversations.map((conv) => (
                    <View
                      key={conv.id}
                      style={[
                        styles.historyRow,
                        conv.id === conversationId && styles.modelOptionActive,
                      ]}
                    >
                      <Pressable style={{ flex: 1 }} onPress={() => void openConversation(conv)}>
                        <Text size="xs" bold className="text-white" numberOfLines={1}>
                          {conv.title}
                        </Text>
                        <Text size="2xs" style={{ color: '#9CA3AF' }} numberOfLines={1}>
                          {formatRelativeTime(conv.updatedAt)} · {conv.messageCount} msgs
                        </Text>
                      </Pressable>
                      <Pressable
                        onPress={() => {
                          setRenameTarget(conv);
                          setRenameDraft(conv.title);
                        }}
                        hitSlop={8}
                      >
                        <Edit3 size={14} color="#9CA3AF" />
                      </Pressable>
                      <Pressable onPress={() => handleDeleteConversation(conv)} hitSlop={8}>
                        <Trash2 size={14} color="#F87171" />
                      </Pressable>
                    </View>
                  ))}
                  {historyHasMore ? (
                    <Pressable
                      onPress={() => void refreshHistory(true)}
                      style={[styles.cancelBtn, { alignSelf: 'center', marginTop: 6 }]}
                    >
                      <Text size="xs" bold style={{ color: '#E50914' }}>Load more</Text>
                    </Pressable>
                  ) : null}
                </VStack>
              </ScrollView>
            )}
          </View>
        </View>
      </Modal>

      {/* Rename Modal */}
      <Modal
        visible={Boolean(renameTarget)}
        transparent
        animationType="fade"
        onRequestClose={() => setRenameTarget(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <Text size="md" bold className="text-white mb-2">Rename Conversation</Text>
            <TextInput
              value={renameDraft}
              onChangeText={setRenameDraft}
              maxLength={120}
              style={styles.keyInput}
            />
            <HStack space="sm" className="mt-4 justify-end">
              <Pressable onPress={() => setRenameTarget(null)} style={styles.cancelBtn}>
                <Text size="xs" bold style={{ color: '#9CA3AF' }}>Cancel</Text>
              </Pressable>
              <Pressable onPress={() => void handleConfirmRename()} style={styles.saveBtn}>
                <Text size="xs" bold className="text-white">Save</Text>
              </Pressable>
            </HStack>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0A0A0D' },
  centered: { alignItems: 'center', justifyContent: 'center' },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(229,9,20,0.14)',
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.4)',
  },
  keyBtnActive: {
    backgroundColor: 'rgba(52,211,153,0.12)',
    borderColor: 'rgba(52,211,153,0.4)',
  },
  modelBar: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#181822',
    backgroundColor: '#0D0D12',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#16161F',
    borderWidth: 1,
    borderColor: '#272736',
    flexShrink: 1,
  },
  togglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: '#16161F',
    borderWidth: 1,
    borderColor: '#272736',
  },
  togglePillActive: {
    backgroundColor: 'rgba(229,9,20,0.25)',
    borderColor: '#E50914',
  },
  bubble: {
    maxWidth: '90%',
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
  userBubble: { backgroundColor: '#E50914' },
  aiBubble: {
    backgroundColor: '#16161E',
    borderWidth: 1,
    borderColor: '#262632',
  },
  errorBubble: {
    borderColor: 'rgba(248,113,113,0.55)',
    backgroundColor: 'rgba(127,29,29,0.24)',
  },
  imageTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 4,
  },
  sourceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: '#14141D',
    borderWidth: 1,
    borderColor: '#272734',
  },
  matchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 8,
    borderRadius: 12,
    backgroundColor: '#14141B',
    borderWidth: 1,
    borderColor: '#272734',
  },
  matchPoster: {
    width: 44,
    height: 62,
    borderRadius: 8,
    backgroundColor: '#1F1F28',
  },
  watchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#E50914',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  suggestionRow: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#15151D',
    borderWidth: 1,
    borderColor: '#252532',
  },
  stripBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: 'rgba(251,191,36,0.12)',
    borderTopWidth: 1,
    borderTopColor: 'rgba(251,191,36,0.3)',
  },
  attachPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: '#13131B',
    borderTopWidth: 1,
    borderTopColor: '#232331',
  },
  previewThumb: {
    width: 38,
    height: 38,
    borderRadius: 6,
    backgroundColor: '#1F1F28',
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#1F1F28',
    backgroundColor: '#0E0E13',
  },
  attachBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: '#171720',
    borderWidth: 1,
    borderColor: '#292936',
    alignItems: 'center',
    justifyContent: 'center',
  },
  textInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 132,
    backgroundColor: '#171720',
    borderWidth: 1,
    borderColor: '#292936',
    borderRadius: 14,
    paddingHorizontal: 13,
    paddingVertical: 10,
    color: '#FFFFFF',
    fontSize: 13,
    lineHeight: 18,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#E50914',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#DC2626',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: '#16161E',
    borderRadius: 16,
    padding: 16,
    borderWidth: 1,
    borderColor: '#2A2A36',
  },
  configRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    paddingVertical: 6,
  },
  sectionLabel: { color: '#9CA3AF', letterSpacing: 0.7 },
  chip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#101017',
    borderWidth: 1,
    borderColor: '#292936',
  },
  chipActive: {
    backgroundColor: 'rgba(229,9,20,0.22)',
    borderColor: '#E50914',
  },
  modelOption: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#101017',
    borderWidth: 1,
    borderColor: '#232331',
  },
  modelOptionActive: {
    borderColor: '#E50914',
    backgroundColor: 'rgba(229,9,20,0.12)',
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
    backgroundColor: '#101017',
    borderWidth: 1,
    borderColor: '#232331',
  },
  newChatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: '#E50914',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  keyInput: {
    backgroundColor: '#0A0A0E',
    borderWidth: 1,
    borderColor: '#2D2D3B',
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: '#FFFFFF',
    fontSize: 13,
  },
  cancelBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  saveBtn: {
    backgroundColor: '#E50914',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
    minWidth: 70,
    alignItems: 'center',
  },
});
