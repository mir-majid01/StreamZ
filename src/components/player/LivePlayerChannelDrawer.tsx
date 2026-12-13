import { useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, StyleSheet, TextInput } from 'react-native';
import { Search, X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { HStack } from '@/components/ui/hstack';
import { Heading } from '@/components/ui/heading';
import { Icon } from '@/components/ui/icon';
import { Text } from '@/components/ui/text';
import { Focusable } from '@/src/components/Focusable';
import type { LiveChannel } from '@/src/services/DaddyLiveService';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface LivePlayerChannelDrawerProps {
  visible: boolean;
  channels: LiveChannel[];
  activeChannelId: string;
  resolvingId?: string | null;
  onSelect: (channel: LiveChannel) => void;
  onClose: () => void;
}

const ChannelRow = ({
  channel,
  active,
  resolving,
  onSelect,
}: {
  channel: LiveChannel;
  active: boolean;
  resolving: boolean;
  onSelect: (channel: LiveChannel) => void;
}) => (
  <Focusable
    onPress={() => onSelect(channel)}
    className={`mb-1 rounded-lg px-3 py-3 ${active ? 'bg-primary/20' : ''}`}
    focusedClassName={`bg-primary/20 ${TV_FOCUS_BORDER_CLASSNAME}`}
  >
    <Text
      size="sm"
      className={
        active ? 'font-semibold text-foreground' : 'text-muted-foreground'
      }
      numberOfLines={1}
    >
      {channel.name}
      {resolving ? '…' : ''}
    </Text>
    {channel.nowPlaying ? (
      <Text size="xs" className="text-muted-foreground" numberOfLines={1}>
        {channel.nowPlaying}
      </Text>
    ) : null}
  </Focusable>
);

export const LivePlayerChannelDrawer = ({
  visible,
  channels,
  activeChannelId,
  resolvingId,
  onSelect,
  onClose,
}: LivePlayerChannelDrawerProps) => {
  const [query, setQuery] = useState('');

  useEffect(() => {
    if (!visible) setQuery('');
  }, [visible]);

  const filteredChannels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return channels;
    return channels.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        (c.nowPlaying && c.nowPlaying.toLowerCase().includes(q)),
    );
  }, [channels, query]);

  if (!visible) return null;

  const renderItem = ({ item }: { item: LiveChannel }) => (
    <ChannelRow
      channel={item}
      active={item.id === activeChannelId}
      resolving={item.id === resolvingId}
      onSelect={onSelect}
    />
  );

  return (
    <Box style={StyleSheet.absoluteFill} className="z-50">
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose}>
        <Box className="h-full w-full bg-background/70" />
      </Pressable>
      <Box className="absolute bottom-0 right-0 top-0 w-[45%] bg-card">
        <HStack className="items-center justify-between px-4 py-3">
          <Heading size="md" className="text-foreground">
            Channels
          </Heading>
          <Focusable
            onPress={onClose}
            className="rounded-full p-1"
            focusedClassName={`bg-primary ${TV_FOCUS_BORDER_CLASSNAME}`}
          >
            <Icon as={X} className="text-foreground" />
          </Focusable>
        </HStack>
        <Box className="mb-2 px-4">
          <HStack
            space="xs"
            className="items-center rounded-lg border border-border/70 bg-background/60 px-3 py-1.5"
          >
            <Icon as={Search} size="xs" className="text-muted-foreground" />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search channels…"
              placeholderTextColor="rgba(255,255,255,0.4)"
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              style={{ flex: 1, color: '#FFFFFF', fontSize: 13, paddingVertical: 4 }}
            />
            {query.length > 0 ? (
              <Pressable onPress={() => setQuery('')} hitSlop={8}>
                <Icon as={X} size="xs" className="text-muted-foreground" />
              </Pressable>
            ) : null}
          </HStack>
        </Box>
        {/* Android's ReactViewGroup.drawChild asks BlendModeHelper.needsIsolatedLayer about
            every sibling of every child it draws, so one container of N realized children
            costs N^2 tag reads per frame. Rendering a window of the catalogue instead of all
            ~12.5k rows keeps N at the handful on screen. No getItemLayout: a row is one line
            without nowPlaying and two with it, so its height is not knowable here. */}
        <FlatList
          className="flex-1 px-4 pb-6"
          data={filteredChannels}
          keyExtractor={(item) => item.id}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          initialNumToRender={10}
          maxToRenderPerBatch={10}
          windowSize={7}
          removeClippedSubviews
        />
      </Box>
    </Box>
  );
};
