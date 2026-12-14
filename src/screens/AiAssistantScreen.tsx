import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Cpu,
  KeyRound,
  Play,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react-native';
import { HStack } from '@/components/ui/hstack';
import { VStack } from '@/components/ui/vstack';
import { Text } from '@/components/ui/text';
import {
  askMovieAi,
  DEFAULT_NVIDIA_MODEL,
  fetchLiveNvidiaModels,
  getSavedNvidiaApiKey,
  getSavedNvidiaModel,
  getSharedAiStatus,
  NVIDIA_MODELS,
  saveNvidiaApiKey,
  saveNvidiaModel,
  type AiChatMessage,
  type NvidiaModelOption,
} from '@/src/services/MovieAiService';
import { getTitle, type MediaItem } from '@/src/types';
import type { RootStackScreenProps } from '@/src/navigation/types';

const SUGGESTIONS = [
  'Best Indian OTT thrillers like Mirzapur',
  'Tell me about Alan Ritchson in Reacher',
  'Mind-bending sci-fi movies like Interstellar',
  'Popular Indian reality & TV shows',
];

export const AiAssistantScreen = ({
  navigation,
}: RootStackScreenProps<'AiAssistant'>) => {
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<AiChatMessage>>(null);

  const [messages, setMessages] = useState<AiChatMessage[]>([
    {
      role: 'assistant',
      content:
        'Hey! I am StreamZ AI — ask me about any movie, web series, actor, character, or mood, and I will pull up direct cards you can watch right away.',
    },
  ]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState('');
  const [hasPersonalKey, setHasPersonalKey] = useState(false);
  const [sharedKeyActive, setSharedKeyActive] = useState(false);

  const [modelModalOpen, setModelModalOpen] = useState(false);
  const [selectedModel, setSelectedModel] = useState(DEFAULT_NVIDIA_MODEL);
  const [models, setModels] = useState<NvidiaModelOption[]>(NVIDIA_MODELS);
  const [refreshingModels, setRefreshingModels] = useState(false);

  useEffect(() => {
    void Promise.all([
      getSavedNvidiaApiKey(),
      getSavedNvidiaModel(),
      getSharedAiStatus(),
    ]).then(([k, m, shared]) => {
      setHasPersonalKey(Boolean(k));
      setApiKeyDraft(k);
      setSharedKeyActive(shared.configured);
      setSelectedModel(m || shared.defaultModel || DEFAULT_NVIDIA_MODEL);
    });
  }, []);

  const currentModelLabel =
    models.find((m) => m.id === selectedModel)?.label ??
    selectedModel.split('/').pop() ??
    selectedModel;

  const sendPrompt = async (promptText: string) => {
    const clean = promptText.trim();
    if (!clean || sending) return;
    const nextHistory: AiChatMessage[] = [...messages, { role: 'user', content: clean }];
    setMessages(nextHistory);
    setInput('');
    setSending(true);
    setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 80);

    try {
      const res = await askMovieAi(nextHistory, selectedModel);
      if (res.usedModel !== selectedModel) {
        setSelectedModel(res.usedModel);
        void saveNvidiaModel(res.usedModel);
      }
      setMessages((prev) => [
        ...prev,
        { role: 'assistant', content: res.reply, matches: res.matches },
      ]);
    } catch (e) {
      setMessages((prev) => [
        ...prev,
        {
          role: 'assistant',
          content: e instanceof Error ? e.message : 'Could not reach AI right now.',
        },
      ]);
    } finally {
      setSending(false);
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 120);
    }
  };

  const handleSaveKey = async () => {
    await saveNvidiaApiKey(apiKeyDraft);
    setHasPersonalKey(Boolean(apiKeyDraft.trim()));
    setKeyModalOpen(false);
  };

  const handleClearPersonalKey = async () => {
    setApiKeyDraft('');
    await saveNvidiaApiKey('');
    setHasPersonalKey(false);
    setKeyModalOpen(false);
  };

  const handleSelectModel = async (id: string) => {
    setSelectedModel(id);
    await saveNvidiaModel(id);
    setModelModalOpen(false);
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
    ? 'Personal Key'
    : sharedKeyActive
      ? 'Shared Key'
      : 'API Key';

  return (
    <KeyboardAvoidingView
      style={[styles.container, { paddingTop: insets.top + 6 }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <HStack className="items-center justify-between px-4 pb-3 border-b border-border">
        <HStack space="sm" className="items-center">
          <Pressable onPress={() => navigation.goBack()} hitSlop={12} style={styles.iconBtn}>
            <ArrowLeft size={20} color="#FFFFFF" />
          </Pressable>
          <HStack space="xs" className="items-center">
            <Sparkles size={18} color="#E50914" />
            <VStack>
              <Text size="md" bold className="text-white">
                StreamZ AI
              </Text>
              <Text size="2xs" style={{ color: '#9CA3AF' }}>
                Movies, series, cast & instant access
              </Text>
            </VStack>
          </HStack>
        </HStack>

        <Pressable
          onPress={() => setKeyModalOpen(true)}
          style={[styles.keyBtn, keyReady && styles.keyBtnActive]}
          hitSlop={8}
        >
          <KeyRound size={14} color={keyReady ? '#34D399' : '#E50914'} />
          <Text size="2xs" bold style={{ color: keyReady ? '#34D399' : '#FFFFFF' }}>
            {keyBadgeText}
          </Text>
        </Pressable>
      </HStack>

      <View style={styles.modelBar}>
        <Pressable
          onPress={() => setModelModalOpen(true)}
          style={styles.modelPill}
          hitSlop={6}
        >
          <Cpu size={13} color="#E50914" />
          <Text size="2xs" bold style={{ color: '#E5E7EB' }} numberOfLines={1}>
            Model: {currentModelLabel}
          </Text>
          <ChevronDown size={13} color="#9CA3AF" />
        </Pressable>
      </View>

      <FlatList
        ref={listRef}
        data={messages}
        keyExtractor={(_, idx) => String(idx)}
        contentContainerStyle={{ padding: 16, gap: 12 }}
        renderItem={({ item }) => {
          const isUser = item.role === 'user';
          return (
            <View style={{ alignItems: isUser ? 'flex-end' : 'flex-start' }}>
              <View style={[styles.bubble, isUser ? styles.userBubble : styles.aiBubble]}>
                <Text size="sm" style={{ color: '#FFFFFF', lineHeight: 20 }}>
                  {item.content}
                </Text>
              </View>

              {!isUser && item.matches && item.matches.length > 0 ? (
                <VStack space="xs" style={{ width: '100%', marginTop: 8 }}>
                  {item.matches.map((media) => {
                    const poster = media.poster_path
                      ? `https://image.tmdb.org/t/p/w185${media.poster_path}`
                      : null;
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
          sending ? (
            <HStack space="sm" className="items-center py-2">
              <ActivityIndicator color="#E50914" size="small" />
              <Text size="xs" style={{ color: '#9CA3AF' }}>
                Thinking…
              </Text>
            </HStack>
          ) : messages.length <= 1 ? (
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

      <View style={[styles.inputBar, { paddingBottom: Math.max(insets.bottom, 10) }]}>
        <TextInput
          value={input}
          onChangeText={setInput}
          placeholder="Ask about any movie, actor, character…"
          placeholderTextColor="#6B7280"
          style={styles.textInput}
          multiline
          maxLength={400}
        />
        <Pressable
          onPress={() => void sendPrompt(input)}
          disabled={!input.trim() || sending}
          style={[styles.sendBtn, (!input.trim() || sending) && { opacity: 0.45 }]}
        >
          <Send size={18} color="#FFFFFF" />
        </Pressable>
      </View>

      {/* Model Selector Modal */}
      <Modal
        visible={modelModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setModelModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={[styles.modalCard, { maxHeight: '78%' }]}>
            <HStack className="items-center justify-between mb-2">
              <Text size="md" bold className="text-white">
                Select AI Model
              </Text>
              <HStack space="sm" className="items-center">
                <Pressable
                  onPress={() => void handleRefreshModels()}
                  disabled={refreshingModels}
                  hitSlop={10}
                >
                  {refreshingModels ? (
                    <ActivityIndicator size="small" color="#E50914" />
                  ) : (
                    <RefreshCw size={16} color="#9CA3AF" />
                  )}
                </Pressable>
                <Pressable onPress={() => setModelModalOpen(false)} hitSlop={10}>
                  <X size={20} color="#9CA3AF" />
                </Pressable>
              </HStack>
            </HStack>
            <Text size="xs" style={{ color: '#9CA3AF', marginBottom: 10 }}>
              Choose a smart, high-context NVIDIA NIM model. Tap refresh to load all live models.
            </Text>
            <ScrollView style={{ maxHeight: 360 }} showsVerticalScrollIndicator={false}>
              <VStack space="xs">
                {models.map((m) => {
                  const active = m.id === selectedModel;
                  return (
                    <Pressable
                      key={m.id}
                      onPress={() => void handleSelectModel(m.id)}
                      style={[styles.modelOption, active && styles.modelOptionActive]}
                    >
                      <VStack style={{ flex: 1 }}>
                        <Text size="xs" bold className="text-white">
                          {m.label}
                        </Text>
                        <Text size="2xs" style={{ color: '#9CA3AF' }}>
                          {m.subtitle}
                        </Text>
                      </VStack>
                      {active ? <Check size={16} color="#E50914" /> : null}
                    </Pressable>
                  );
                })}
              </VStack>
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Personal / Shared API Key Modal */}
      <Modal
        visible={keyModalOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setKeyModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <HStack className="items-center justify-between mb-2">
              <Text size="md" bold className="text-white">
                NVIDIA API Key
              </Text>
              <Pressable onPress={() => setKeyModalOpen(false)} hitSlop={10}>
                <X size={20} color="#9CA3AF" />
              </Pressable>
            </HStack>
            <Text size="xs" style={{ color: '#9CA3AF', marginBottom: 12 }}>
              {sharedKeyActive
                ? 'Shared StreamZ AI key is active. Optionally paste your own NVIDIA NIM key (nvapi-...) below to override it on this device.'
                : 'Paste your NVIDIA NIM key (nvapi-...) from build.nvidia.com. Stored locally on this device only.'}
            </Text>
            <TextInput
              value={apiKeyDraft}
              onChangeText={setApiKeyDraft}
              placeholder="nvapi-..."
              placeholderTextColor="#52525B"
              autoCapitalize="none"
              autoCorrect={false}
              secureTextEntry
              style={styles.keyInput}
            />
            <HStack space="sm" className="mt-4 justify-end">
              {hasPersonalKey ? (
                <Pressable onPress={() => void handleClearPersonalKey()} style={styles.cancelBtn}>
                  <Text size="xs" bold style={{ color: '#F87171' }}>
                    Use Shared
                  </Text>
                </Pressable>
              ) : null}
              <Pressable onPress={() => setKeyModalOpen(false)} style={styles.cancelBtn}>
                <Text size="xs" bold style={{ color: '#9CA3AF' }}>
                  Cancel
                </Text>
              </Pressable>
              <Pressable onPress={() => void handleSaveKey()} style={styles.saveBtn}>
                <Text size="xs" bold className="text-white">
                  Save Key
                </Text>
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
    width: 36,
    height: 36,
    borderRadius: 18,
    backgroundColor: 'rgba(255,255,255,0.08)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  keyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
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
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: '#181822',
    backgroundColor: '#0D0D12',
    flexDirection: 'row',
    alignItems: 'center',
  },
  modelPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    backgroundColor: '#16161F',
    borderWidth: 1,
    borderColor: '#272736',
    maxWidth: '100%',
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
  bubble: {
    maxWidth: '88%',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  userBubble: {
    backgroundColor: '#E50914',
  },
  aiBubble: {
    backgroundColor: '#16161E',
    borderWidth: 1,
    borderColor: '#262632',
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
  inputBar: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 10,
    borderTopWidth: 1,
    borderTopColor: '#1F1F28',
    backgroundColor: '#0E0E13',
  },
  textInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 110,
    backgroundColor: '#171720',
    borderWidth: 1,
    borderColor: '#292936',
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 10,
    color: '#FFFFFF',
    fontSize: 13,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    backgroundColor: '#E50914',
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 360,
    backgroundColor: '#16161E',
    borderRadius: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: '#2A2A36',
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
  cancelBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  saveBtn: {
    backgroundColor: '#E50914',
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 8,
  },
});
