import { useState } from 'react';
import { FlatList } from 'react-native';
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowLeft, Play, Trash2 } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Button, ButtonText } from '@/components/ui/button';
import { Center } from '@/components/ui/center';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';
import { ConfirmDialog } from '@/src/components/ConfirmDialog';
import { Focusable } from '@/src/components/Focusable';
import {
  useWatchHistory,
  type WatchHistoryEntry,
} from '@/src/hooks/useWatchHistory';
import { TMDBService } from '@/src/services/TMDBService';
import { getTitle } from '@/src/types';
import { formatPlaybackTime } from '@/src/utils/reopenResume';
import { watchHistoryKey } from '@/src/utils/watchHistory';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';
import type { RootStackParamList } from '@/src/navigation/types';

type Nav = NativeStackNavigationProp<RootStackParamList>;
type FilterMode = 'all' | 'in_progress' | 'completed';

const formatWatchedAt = (timestamp: number) =>
  timestamp > 0
    ? new Date(timestamp).toLocaleDateString(undefined, {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      })
    : '';

export const HistoryScreen = () => {
  const insets = useSafeAreaInsets();
  const navigation = useNavigation<Nav>();
  const { entries, remove, clearAll } = useWatchHistory();
  const [filter, setFilter] = useState<FilterMode>('all');
  const [confirmClear, setConfirmClear] = useState(false);

  const visibleEntries = entries.filter((entry) => {
    if (filter === 'in_progress') return !entry.completed;
    if (filter === 'completed') return entry.completed;
    return true;
  });

  const playEntry = (entry: WatchHistoryEntry) => {
    const title = getTitle(entry.item);
    const hasEpisode = entry.season != null && entry.episode != null;
    navigation.navigate('Player', {
      item: entry.item,
      title,
      season: entry.season,
      episode: entry.episode,
      subtitle: hasEpisode ? `S${entry.season} E${entry.episode}` : undefined,
      resumeFrom: !entry.completed && entry.position > 0 ? entry.position : undefined,
    });
  };

  return (
    <Box className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <HStack space="md" className="items-center px-4 py-3">
        <Focusable
          onPress={() => navigation.goBack()}
          hitSlop={12}
          className="rounded-full"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Icon as={ArrowLeft} size="xl" className="text-foreground" />
        </Focusable>
        <Heading size="xl" bold className="flex-1 text-foreground">
          Watch History
        </Heading>
        {entries.length > 0 ? (
          <Button
            size="sm"
            variant="outline"
            onPress={() => setConfirmClear(true)}
          >
            <ButtonText className="text-foreground">Clear</ButtonText>
          </Button>
        ) : null}
      </HStack>

      {entries.length > 0 ? (
        <HStack space="sm" className="px-4 pb-3">
          {(
            [
              { id: 'all', label: `All (${entries.length})` },
              {
                id: 'in_progress',
                label: `In progress (${entries.filter((e) => !e.completed).length})`,
              },
              {
                id: 'completed',
                label: `Watched (${entries.filter((e) => e.completed).length})`,
              },
            ] as const
          ).map((tab) => {
            const active = filter === tab.id;
            return (
              <Button
                key={tab.id}
                size="sm"
                variant={active ? 'default' : 'outline'}
                onPress={() => setFilter(tab.id)}
              >
                <ButtonText
                  className={
                    active ? 'text-primary-foreground' : 'text-foreground'
                  }
                >
                  {tab.label}
                </ButtonText>
              </Button>
            );
          })}
        </HStack>
      ) : null}

      {visibleEntries.length === 0 ? (
        <Center className="flex-1 px-8">
          <Text className="text-center text-muted-foreground">
            {entries.length === 0
              ? 'Your watch history is empty. Movies and shows you watch will appear here so you can jump back in anytime.'
              : 'No titles match this filter.'}
          </Text>
        </Center>
      ) : (
        <FlatList
          data={visibleEntries}
          keyExtractor={(entry) => watchHistoryKey(entry.item)}
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingBottom: insets.bottom + 24,
            gap: 12,
          }}
          renderItem={({ item: entry }) => (
            <HistoryRow
              entry={entry}
              onPress={() => navigation.navigate('Detail', { item: entry.item })}
              onPlay={() => playEntry(entry)}
              onDelete={() => remove(entry.item)}
            />
          )}
        />
      )}

      <ConfirmDialog
        visible={confirmClear}
        title="Clear watch history?"
        message="This removes all watched entries from your History list. Your Continue Watching queue stays separate."
        confirmLabel="Clear all"
        cancelLabel="Cancel"
        destructive
        onConfirm={() => {
          setConfirmClear(false);
          clearAll();
        }}
        onCancel={() => setConfirmClear(false)}
      />
    </Box>
  );
};

const HistoryRow = ({
  entry,
  onPress,
  onPlay,
  onDelete,
}: {
  entry: WatchHistoryEntry;
  onPress: () => void;
  onPlay: () => void;
  onDelete: () => void;
}) => {
  const poster = TMDBService.getImageUrl(entry.item.poster_path, 'w300');
  const title = getTitle(entry.item);
  const progressRatio =
    entry.duration > 0 ? Math.min(1, Math.max(0, entry.position / entry.duration)) : 0;
  const dateLabel = formatWatchedAt(entry.watchedAt);
  const episodeTag =
    entry.season != null && entry.episode != null
      ? `S${entry.season} E${entry.episode}`
      : null;

  const statusText = entry.completed
    ? `Watched${dateLabel ? ` · ${dateLabel}` : ''}`
    : entry.duration > 0
      ? `${formatPlaybackTime(entry.position)} / ${formatPlaybackTime(entry.duration)}${
          dateLabel ? ` · ${dateLabel}` : ''
        }`
      : `Paused at ${formatPlaybackTime(entry.position)}${dateLabel ? ` · ${dateLabel}` : ''}`;

  return (
    <Box className="rounded-xl bg-card p-3">
      <HStack space="md" className="items-center">
        <Focusable
          onPress={onPress}
          className="rounded-md"
          focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
        >
          <Box className="h-24 w-16 overflow-hidden rounded-md bg-background">
            {poster ? (
              <Image
                source={{ uri: poster }}
                alt={title}
                resizeMode="cover"
                className="h-full w-full"
              />
            ) : null}
          </Box>
        </Focusable>

        <VStack className="flex-1" space="xs">
          <Heading size="sm" className="text-foreground" numberOfLines={2}>
            {title}
          </Heading>
          {episodeTag ? (
            <Text size="xs" bold className="text-primary">
              {episodeTag}
            </Text>
          ) : null}
          <Text size="xs" className="text-muted-foreground" numberOfLines={1}>
            {statusText}
          </Text>
          {!entry.completed && progressRatio > 0 ? (
            <Box className="mt-1 h-1 w-full overflow-hidden rounded-full bg-background">
              <Box
                className="h-full bg-primary"
                style={{ width: `${Math.round(progressRatio * 100)}%` }}
              />
            </Box>
          ) : null}
        </VStack>

        <VStack space="xs" className="items-center">
          <Focusable
            onPress={onPlay}
            className="rounded-full bg-primary p-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={Play} className="text-primary-foreground" />
          </Focusable>

          <Focusable
            onPress={onDelete}
            className="rounded-full bg-background/40 p-2"
            focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
          >
            <Icon as={Trash2} className="text-foreground" />
          </Focusable>
        </VStack>
      </HStack>
    </Box>
  );
};
