import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  TextInput,
  View,
  Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Cpu,
  Edit3,
  ExternalLink,
  History,
  ImagePlus,
  KeyRound,
  MessageSquarePlus,
  Play,
  RotateCcw,
  Send,
  Share2,
  ShieldCheck,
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
import { BACKGROUND, BRAND_COLOR, RADIUS, SURFACE, TEXT_COLOR } from '@/src/theme/tokens';
import {
  clearPersonalNvidiaApiKey,
  getSavedNvidiaApiKey,
  getSharedAiStatus,
  isValidNvidiaKeyFormat,
  NVIDIA_MODELS,
  saveNvidiaApiKey,
} from '@/src/services/MovieAiService';
import {
  appendMessagesToAiSession,
  getAiSessionSnapshot,
  openExistingAiSession,
  removeMessageFromAiSession,
  startAiSessionRequest,
  startNewAiSession,
  stopActiveAiGeneration,
  subscribeAiSession,
  updateAiSessionTitle,
} from '@/src/services/AiSessionManager';
import { pickDeviceImageAsDataUrl } from '@/src/utils/aiImagePicker';
import {
  inspectAndSanitizeUserPrompt,
  PROMPT_INJECTION_REFUSAL,
  selectAutoAiPlan,
  type AutoAiPlan,
} from '@/src/utils/aiPolicy';
import {
  AI_DAILY_REQUEST_LIMIT,
  getAiQuotaStatus,
  type AiQuotaStatus,
} from '@/src/utils/aiQuota';
import { currentUserUid } from '@/src/firebase/init';
import {
  createMessageId,
  deleteAiConversation,
  deleteAiMessage,
  listAiConversations,
  loadAiMessages,
  renameAiConversation,
  type AiConversationSummary,
  type StoredAiMessage,
} from '@/src/services/AiConversationStore';
import {
  buildAiAppContext,
  fetchTrendingContextSummary,
  summarizeContextBadges,
} from '@/src/utils/aiContext';
import { CATALOG_REGIONS, useCatalogRegion } from '@/src/hooks/useCatalogRegion';
import { useServers } from '@/src/hooks/useServers';
import { ACTIVE_STREAMING_PROVIDERS } from '@/src/config/streamingProviders';
import { buildBrowseChips, buildHomeFeed } from '@/src/config/homeFeed';
import {
  CATALOG_DELISTED_IDS,
  CATALOG_LISTED_PROVIDERS,
  CATALOG_PROVIDERS,
} from '@/src/services/catalog/providers';
import { DELISTED_EXTRACTORS } from '@/src/services/StreamflixService';
import {
  LEGACY_PH_SOURCE,
  LIVE_TV_PLAYLIST_SOURCES,
} from '@/src/services/liveTv/playlistSources';
import { MANGA_CATEGORIES } from '@/src/services/MangaService';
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
  const nearBottomRef = useRef(true);

  const { region } = useCatalogRegion();
  const { servers } = useServers();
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

  // Module-scoped AI session persists live generation across navigating back.
  const [session, setSession] = useState(() => getAiSessionSnapshot());
  const { conversationId, conversationTitle, messages, sending, liveStages, lastPlan } = session;

  const [input, setInput] = useState('');
  const [editingMsgId, setEditingMsgId] = useState<string | null>(null);

  // Android edge-to-edge keyboard height tracking (adjustResize does not shrink edge-to-edge windows).
  const [keyboardHeight, setKeyboardHeight] = useState(0);

  // Attached image state (shown only when the selected model supports vision).
  const [attachedImageDataUrl, setAttachedImageDataUrl] = useState<string | null>(null);
  const [attachedImageLabel, setAttachedImageLabel] = useState('');
  const [imageLoading, setImageLoading] = useState(false);

  const [stagesExpanded, setStagesExpanded] = useState(false);

  // Keys & request quota (models/thinking are auto-routed, not user-configurable).
  const [quotaStatus, setQuotaStatus] = useState<AiQuotaStatus>({
    dailyUsed: 0,
    dailyLimit: AI_DAILY_REQUEST_LIMIT,
    dailyRemaining: AI_DAILY_REQUEST_LIMIT,
    minuteUsed: 0,
    minuteLimit: 6,
    minuteRemaining: 6,
    dayKey: '',
  });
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

  const refreshQuota = useCallback(async () => {
    const status = await getAiQuotaStatus(currentUserUid() || 'anon');
    setQuotaStatus(status);
  }, []);

  useEffect(() => {
    void Promise.all([
      getSavedNvidiaApiKey(),
      getSharedAiStatus(),
      fetchTrendingContextSummary(),
      getAiQuotaStatus(currentUserUid() || 'anon'),
    ]).then(([k, shared, trending, quota]) => {
      setHasPersonalKey(Boolean(k));
      setSharedKeyActive(shared.configured);
      setTrendingCtx(trending);
      setQuotaStatus(quota);
    });
  }, []);

  const catalogKnowledge = useMemo(() => {
    const regionName =
      CATALOG_REGIONS.find((r) => r.code === region)?.name ?? region ?? 'India';
    const bySub = new Map<string, string[]>();
    for (const p of ACTIVE_STREAMING_PROVIDERS) {
      const bucket = bySub.get(p.categoryLabel) ?? [];
      bucket.push(p.name);
      bySub.set(p.categoryLabel, bucket);
    }
    const ottPlatforms = Array.from(bySub.entries()).map(
      ([label, names]) => `${label}: ${names.join(', ')}`,
    );
    const homeRows = buildHomeFeed(region || 'IN', regionName).map((r) => r.title);
    const browseChips = buildBrowseChips(region || 'IN').map((c) => c.label);
    const playbackServers = servers.map((s) => s.name).filter(Boolean);
    const catalogSources = [
      ...CATALOG_LISTED_PROVIDERS.map((p) => `${p.name} (${p.language})`),
      'Tooniboy (Hindi anime)',
      'FlixQuest (multi-provider)',
    ];
    const delistedSources = [
      ...CATALOG_PROVIDERS.filter((p) => CATALOG_DELISTED_IDS.has(p.id)).map((p) => p.name),
      ...Array.from(DELISTED_EXTRACTORS),
    ];
    const liveTvSources = [LEGACY_PH_SOURCE, ...LIVE_TV_PLAYLIST_SOURCES].map(
      (s) => s.label,
    );
    const mangaCategories = MANGA_CATEGORIES.map((c) => c.label);
    return {
      ottPlatforms,
      homeRows,
      browseChips,
      playbackServers,
      catalogSources,
      delistedSources,
      liveTvSources,
      mangaCategories,
    };
  }, [region, servers]);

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
    ...catalogKnowledge,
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
    setSession(getAiSessionSnapshot());
    return subscribeAiSession((next) => {
      setSession(next);
    });
  }, []);

  // In auto-routing mode, image uploads are shown only when at least one
  // preset model supports vision; attaching an image automatically selects it.
  const supportsVision = NVIDIA_MODELS.some((m) => Boolean(m.supportsVision));
  const supportsVisionRef = useRef(supportsVision);
  supportsVisionRef.current = supportsVision;
  const activeModeLabel = lastPlan ? lastPlan.reasonLabel : 'Auto · Smart Routing';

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
    startNewAiSession();
    setEditingMsgId(null);
    setInput('');
    setAttachedImageDataUrl(null);
    setAttachedImageLabel('');
    setHistoryOpen(false);
  };

  const openConversation = async (conv: AiConversationSummary) => {
    setHistoryOpen(false);
    const loaded = await loadAiMessages(conv.id, 80);
    openExistingAiSession(conv.id, conv.title, loaded);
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
      updateAiSessionTitle(renameTarget.id, clean);
    }
    setRenameTarget(null);
  };

  const stopGeneration = () => {
    stopActiveAiGeneration();
  };

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    const imgData = supportsVision ? attachedImageDataUrl : null;
    const imgLabel = supportsVision ? attachedImageLabel : '';
    if ((!clean && !imgData) || sending) return;

    const effectiveContent =
      clean || 'Identify the movie/series, visible text, or actors in this image.';

    const inspected = inspectAndSanitizeUserPrompt(effectiveContent);
    if (inspected.blocked) {
      const userMsg: StoredAiMessage = {
        id: createMessageId(),
        role: 'user',
        content: inspected.text,
        createdAt: Date.now(),
        status: 'complete',
      };
      const refusedMsg: StoredAiMessage = {
        id: createMessageId(),
        role: 'assistant',
        content: inspected.reason ?? PROMPT_INJECTION_REFUSAL,
        createdAt: Date.now(),
        status: 'complete',
      };
      appendMessagesToAiSession([userMsg, refusedMsg]);
      setInput('');
      setEditingMsgId(null);
      setAttachedImageDataUrl(null);
      setAttachedImageLabel('');
      return;
    }

    const autoPlan = selectAutoAiPlan(inspected.text, { hasImage: Boolean(imgData) });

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
          content: inspected.text,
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
        setInput('');
        setEditingMsgId(null);
        setAttachedImageDataUrl(null);
        setAttachedImageLabel('');
        void startAiSessionRequest({
          historyForModel: keptHistory,
          visibleMessages: [...keptHistory, assistantPlaceholder],
          assistantPlaceholderId: assistantPlaceholder.id,
          plan: autoPlan,
          appContext,
          userMessage: updatedUserMsg,
          deletedMessageIds: deletedIds,
          imageForLastUser: imgData,
          promptTextForTitle: inspected.text,
          onFinished: () => void refreshQuota(),
        });
        return;
      }
      setEditingMsgId(null);
    }

    const userMsg: StoredAiMessage = {
      id: createMessageId(),
      role: 'user',
      content: inspected.text,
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
    setInput('');
    setAttachedImageDataUrl(null);
    setAttachedImageLabel('');
    nearBottomRef.current = true;
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 60);

    void startAiSessionRequest({
      historyForModel: nextHistory,
      visibleMessages: [...nextHistory, assistantPlaceholder],
      assistantPlaceholderId: assistantPlaceholder.id,
      plan: autoPlan,
      appContext,
      userMessage: userMsg,
      imageForLastUser: imgData,
      promptTextForTitle: inspected.text,
      onFinished: () => void refreshQuota(),
    });
  };

  const handleRegenerate = async (assistantMsgId: string) => {
    if (sending) return;
    const idx = messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    const preceding = messages.slice(0, idx);
    const lastUser = [...preceding].reverse().find((m) => m.role === 'user');
    const autoPlan = selectAutoAiPlan(lastUser?.content ?? '', { hasImage: false });
    const placeholder: StoredAiMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      createdAt: Date.now(),
      status: 'streaming',
    };
    void startAiSessionRequest({
      historyForModel: preceding,
      visibleMessages: [...preceding, placeholder, ...messages.slice(idx + 1)],
      assistantPlaceholderId: assistantMsgId,
      plan: autoPlan,
      appContext,
      promptTextForTitle: lastUser?.content,
      onFinished: () => void refreshQuota(),
    });
  };

  const handleEditMessage = (msg: StoredAiMessage) => {
    setEditingMsgId(msg.id);
    setInput(msg.content);
  };

  const handleDeleteMessage = (msgId: string) => {
    if (msgId === 'welcome') return;
    removeMessageFromAiSession(msgId);
    if (conversationId) void deleteAiMessage(conversationId, msgId);
  };

  const handlePickDeviceImage = async () => {
    if (!supportsVisionRef.current || imageLoading) return;
    setImageLoading(true);
    try {
      const picked = await pickDeviceImageAsDataUrl();
      if (!picked || !supportsVisionRef.current) return;
      setAttachedImageDataUrl(picked.dataUrl);
      setAttachedImageLabel(picked.label);
    } catch (e) {
      Alert.alert(
        'Could not attach image',
        e instanceof Error ? e.message : 'Unable to read the selected image.',
      );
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
      <HStack style={styles.header}>
        <HStack space="sm" className="items-center" style={{ flex: 1, marginRight: 8 }}>
          <Pressable
            onPress={() => navigation.goBack()}
            hitSlop={10}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel="Back"
          >
            <ArrowLeft size={18} color={TEXT_COLOR.primary} />
          </Pressable>
          <View style={styles.brandBadge}>
            <Sparkles size={14} color={BRAND_COLOR.bright} />
          </View>
          <VStack style={{ flex: 1 }}>
            <Text size="sm" bold style={{ color: TEXT_COLOR.primary, letterSpacing: -0.2 }} numberOfLines={1}>
              {conversationId ? conversationTitle : 'StreamZ AI'}
            </Text>
            <Text size="2xs" style={{ color: sending ? BRAND_COLOR.bright : TEXT_COLOR.tertiary }} numberOfLines={1}>
              {sending ? 'Working in background · ' : ''}
              {activeModeLabel}
              {lastPlan?.thinkingEnabled ? ` · ${lastPlan.modelLabel}` : ''}
            </Text>
          </VStack>
        </HStack>

        <HStack space="xs" className="items-center">
          <Pressable
            onPress={openHistoryModal}
            hitSlop={8}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel="Conversations"
          >
            <History size={16} color={TEXT_COLOR.secondary} />
          </Pressable>
          <Pressable
            onPress={startNewConversation}
            hitSlop={8}
            style={styles.iconBtn}
            accessibilityRole="button"
            accessibilityLabel="New chat"
          >
            <MessageSquarePlus size={16} color={TEXT_COLOR.secondary} />
          </Pressable>
          <Pressable
            onPress={() => {
              setApiKeyDraft('');
              setKeyError(null);
              setKeyModalOpen(true);
            }}
            style={[styles.keyBtn, keyReady && styles.keyBtnActive]}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel="API key settings"
          >
            <KeyRound size={11} color={keyReady ? '#34D399' : BRAND_COLOR.bright} />
            <Text size="2xs" bold style={{ color: keyReady ? '#34D399' : TEXT_COLOR.primary }}>
              {keyBadgeText}
            </Text>
          </Pressable>
        </HStack>
      </HStack>

      {/* Read-Only Auto Routing & Quota Status Bar */}
      <View style={styles.modelBar}>
        <View style={styles.modelPill}>
          <Cpu size={11} color={TEXT_COLOR.secondary} />
          <Text size="2xs" style={{ color: TEXT_COLOR.secondary, fontWeight: '600' }} numberOfLines={1}>
            {activeModeLabel}
          </Text>
        </View>

        <View
          style={[
            styles.togglePill,
            quotaStatus.dailyRemaining === 0 && styles.togglePillActive,
          ]}
        >
          <ShieldCheck
            size={11}
            color={quotaStatus.dailyRemaining === 0 ? '#FFFFFF' : '#34D399'}
          />
          <Text
            size="2xs"
            style={{
              color: quotaStatus.dailyRemaining === 0 ? '#FFFFFF' : TEXT_COLOR.secondary,
              fontWeight: '600',
            }}
          >
            {quotaStatus.dailyRemaining}/{quotaStatus.dailyLimit} left
          </Text>
        </View>

        <View style={{ flex: 1, alignItems: 'flex-end' }}>
          <Text size="2xs" numberOfLines={1} style={{ color: TEXT_COLOR.tertiary }}>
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
        contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 14, gap: 14, paddingBottom: 24 }}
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
          if (!isUser && item.id === 'welcome' && messages.length <= 1) {
            return (
              <View style={styles.heroWrap}>
                <View style={styles.heroEmblem}>
                  <Sparkles size={22} color={BRAND_COLOR.bright} />
                </View>
                <Text size="lg" bold style={styles.heroTitle}>
                  Ask StreamZ AI
                </Text>
                <Text size="xs" style={styles.heroSubtitle}>
                  Movies, series, Indian OTT, anime, live providers & your library — auto-routed for fast, accurate answers.
                </Text>
              </View>
            );
          }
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
                  <Text selectable size="sm" style={{ color: '#FFFFFF', lineHeight: 21 }}>
                    {item.content}
                    {item.edited ? ' (edited)' : ''}
                  </Text>
                ) : item.content ? (
                  <AiMarkdown content={item.content} />
                ) : item.status === 'streaming' ? (
                  <HStack space="xs" className="items-center" style={{ paddingVertical: 2 }}>
                    <ActivityIndicator size="small" color={BRAND_COLOR.bright} />
                    <Text size="xs" style={{ color: TEXT_COLOR.tertiary }}>
                      Composing answer…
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
            <VStack space="xs" style={{ marginTop: 8 }}>
              <Text size="2xs" bold style={styles.suggestionsHeader}>
                SUGGESTED PROMPTS
              </Text>
              {SUGGESTIONS.map((s) => (
                <Pressable
                  key={s}
                  onPress={() => void sendPrompt(s)}
                  style={({ pressed }) => [
                    styles.suggestionRow,
                    pressed && styles.suggestionRowPressed,
                  ]}
                >
                  <Sparkles size={13} color={BRAND_COLOR.bright} />
                  <Text size="xs" style={{ color: TEXT_COLOR.primary, flex: 1, lineHeight: 17 }}>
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

      {supportsVision && attachedImageDataUrl ? (
        <View style={styles.attachPreview}>
          <Image source={{ uri: attachedImageDataUrl }} style={styles.previewThumb} />
          <VStack style={{ flex: 1 }}>
            <Text size="2xs" bold className="text-white" numberOfLines={1}>
              {attachedImageLabel || 'Image ready'}
            </Text>
            <Text size="2xs" style={{ color: '#9CA3AF' }}>
              Auto-routed to a vision model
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
        {supportsVision ? (
          <Pressable
            onPress={() => void handlePickDeviceImage()}
            disabled={imageLoading}
            hitSlop={6}
            style={styles.attachBtn}
            accessibilityRole="button"
            accessibilityLabel="Attach image from device"
          >
            {imageLoading ? (
              <ActivityIndicator size="small" color="#E50914" />
            ) : (
              <ImagePlus size={19} color={attachedImageDataUrl ? '#E50914' : '#9CA3AF'} />
            )}
          </Pressable>
        ) : null}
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
            disabled={!input.trim() && !(supportsVision && attachedImageDataUrl)}
            style={[
              styles.sendBtn,
              !input.trim() && !(supportsVision && attachedImageDataUrl) && { opacity: 0.45 },
            ]}
          >
            <Send size={17} color="#FFFFFF" />
          </Pressable>
        )}
      </View>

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
  container: { flex: 1, backgroundColor: BACKGROUND.base },
  centered: { alignItems: 'center', justifyContent: 'center' },
  header: {
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.08)',
    backgroundColor: BACKGROUND.raised,
  },
  brandBadge: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: 'rgba(229,9,20,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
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
    backgroundColor: 'rgba(229,9,20,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.32)',
  },
  keyBtnActive: {
    backgroundColor: 'rgba(52,211,153,0.1)',
    borderColor: 'rgba(52,211,153,0.3)',
  },
  modelBar: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: 'rgba(255,255,255,0.06)',
    backgroundColor: BACKGROUND.base,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
    flexShrink: 1,
  },
  togglePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
  },
  togglePillActive: {
    backgroundColor: 'rgba(229,9,20,0.28)',
    borderColor: BRAND_COLOR.primary,
  },
  heroWrap: {
    alignItems: 'center',
    paddingTop: 22,
    paddingBottom: 10,
    paddingHorizontal: 12,
  },
  heroEmblem: {
    width: 48,
    height: 48,
    borderRadius: 16,
    backgroundColor: 'rgba(229,9,20,0.12)',
    borderWidth: 1,
    borderColor: 'rgba(229,9,20,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 12,
  },
  heroTitle: {
    color: TEXT_COLOR.primary,
    letterSpacing: -0.3,
    textAlign: 'center',
  },
  heroSubtitle: {
    color: TEXT_COLOR.tertiary,
    textAlign: 'center',
    marginTop: 6,
    lineHeight: 18,
    maxWidth: 310,
  },
  suggestionsHeader: {
    color: TEXT_COLOR.tertiary,
    letterSpacing: 0.9,
    marginBottom: 2,
    paddingHorizontal: 2,
  },
  bubble: {
    maxWidth: '90%',
    borderRadius: RADIUS.lg,
    paddingHorizontal: 14,
    paddingVertical: 11,
  },
  userBubble: {
    backgroundColor: BRAND_COLOR.primary,
    borderBottomRightRadius: 6,
  },
  aiBubble: {
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
    borderBottomLeftRadius: 6,
  },
  errorBubble: {
    borderColor: 'rgba(248,113,113,0.45)',
    backgroundColor: 'rgba(127,29,29,0.2)',
  },
  imageTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginBottom: 5,
  },
  sourceChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  matchCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 9,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
  },
  matchPoster: {
    width: 44,
    height: 62,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE.high,
  },
  watchPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: BRAND_COLOR.primary,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
  },
  suggestionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 13,
    paddingVertical: 12,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE.low,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
  },
  suggestionRowPressed: {
    backgroundColor: SURFACE.mid,
    borderColor: 'rgba(255,255,255,0.14)',
  },
  stripBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 7,
    backgroundColor: 'rgba(251,191,36,0.1)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(251,191,36,0.28)',
  },
  attachPreview: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 8,
    backgroundColor: SURFACE.low,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.08)',
  },
  previewThumb: {
    width: 38,
    height: 38,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE.high,
  },
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255,255,255,0.08)',
    backgroundColor: BACKGROUND.raised,
  },
  attachBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.09)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  textInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 132,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.09)',
    borderRadius: 21,
    paddingHorizontal: 15,
    paddingVertical: 10,
    color: TEXT_COLOR.primary,
    fontSize: 13.5,
    lineHeight: 19,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: BRAND_COLOR.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: SURFACE.high,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: BRAND_COLOR.bright,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.78)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
  },
  modalCard: {
    width: '100%',
    maxWidth: 380,
    backgroundColor: SURFACE.low,
    borderRadius: RADIUS.lg,
    padding: 18,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.09)',
  },
  modelOptionActive: {
    borderColor: BRAND_COLOR.primary,
    backgroundColor: 'rgba(229,9,20,0.1)',
  },
  historyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: RADIUS.md,
    backgroundColor: SURFACE.mid,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.07)',
  },
  newChatPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: BRAND_COLOR.primary,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  keyInput: {
    backgroundColor: BACKGROUND.base,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: RADIUS.md,
    paddingHorizontal: 12,
    paddingVertical: 10,
    color: TEXT_COLOR.primary,
    fontSize: 13,
  },
  cancelBtn: { paddingHorizontal: 12, paddingVertical: 8 },
  saveBtn: {
    backgroundColor: BRAND_COLOR.primary,
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: RADIUS.sm,
    minWidth: 70,
    alignItems: 'center',
  },
});
