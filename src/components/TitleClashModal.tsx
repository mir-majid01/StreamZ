import { Modal, Pressable, ScrollView, StyleSheet } from 'react-native';
import { X } from 'lucide-react-native';
import { Box } from '@/components/ui/box';
import { Center } from '@/components/ui/center';
import { Heading } from '@/components/ui/heading';
import { HStack } from '@/components/ui/hstack';
import { Icon } from '@/components/ui/icon';
import { Image } from '@/components/ui/image';
import { Text } from '@/components/ui/text';
import { VStack } from '@/components/ui/vstack';
import { Focusable } from '@/src/components/Focusable';
import { TMDBService } from '@/src/services/TMDBService';
import { getTitle, type MediaItem } from '@/src/types';
import {
  formatDisambiguationMeta,
  hasLanguageSpread,
  itemClashKey,
} from '@/src/utils/titleDisambiguation';
import { TV_FOCUS_BORDER_CLASSNAME } from '@/src/utils/tv';

interface TitleClashModalProps {
  visible: boolean;
  title: string;
  selectedKey: string | null;
  candidates: readonly MediaItem[];
  onSelect: (item: MediaItem) => void;
  onClose: () => void;
}

export const TitleClashModal = ({
  visible,
  title,
  selectedKey,
  candidates,
  onSelect,
  onClose,
}: TitleClashModalProps) => {
  if (!visible || candidates.length === 0) return null;
  const includeLanguage = hasLanguageSpread(candidates);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <Pressable style={styles.scrim} onPress={onClose}>
        <Pressable
          style={styles.sheetWrap}
          onPress={(e) => e.stopPropagation()}
        >
          <Box className="max-h-[78%] w-full rounded-2xl border border-border bg-card p-4">
            <HStack className="mb-3 items-center justify-between" space="sm">
              <VStack className="flex-1">
                <Heading size="md" className="text-foreground" numberOfLines={1}>
                  Which “{title}” did you mean?
                </Heading>
                <Text size="xs" className="text-muted-foreground">
                  {candidates.length} titles share this name — pick the right
                  year and type.
                </Text>
              </VStack>
              <Focusable
                onPress={onClose}
                hitSlop={10}
                accessibilityLabel="Close version picker"
                className="rounded-full bg-background/60 p-2"
                focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
              >
                <Icon as={X} size="sm" className="text-foreground" />
              </Focusable>
            </HStack>

            <ScrollView
              showsVerticalScrollIndicator={false}
              contentContainerStyle={styles.list}
            >
              {candidates.map((candidate, idx) => {
                const key = itemClashKey(candidate);
                const isSelected = key === selectedKey;
                const posterUrl = TMDBService.getImageUrl(
                  candidate.poster_path,
                  'w185',
                );
                const meta = formatDisambiguationMeta(candidate, {
                  includeLanguage,
                });
                const overview = candidate.overview?.trim();

                return (
                  <Focusable
                    key={key}
                    onPress={() => onSelect(candidate)}
                    hasTVPreferredFocus={isSelected || (selectedKey == null && idx === 0)}
                    accessibilityLabel={`${getTitle(candidate)}, ${meta}`}
                    className={`rounded-xl border p-2.5 ${
                      isSelected
                        ? 'border-primary bg-primary/15'
                        : 'border-border bg-background/50'
                    }`}
                    focusedClassName={TV_FOCUS_BORDER_CLASSNAME}
                  >
                    <HStack space="sm" className="items-start">
                      <Box className="h-[84px] w-[56px] overflow-hidden rounded-md bg-muted">
                        {posterUrl ? (
                          <Image
                            source={{ uri: posterUrl }}
                            alt={getTitle(candidate)}
                            resizeMode="cover"
                            className="h-full w-full"
                          />
                        ) : (
                          <Center className="h-full w-full px-1">
                            <Text
                              size="2xs"
                              className="text-center text-muted-foreground"
                              numberOfLines={3}
                            >
                              {getTitle(candidate)}
                            </Text>
                          </Center>
                        )}
                      </Box>

                      <VStack className="flex-1" space="xs">
                        <HStack className="items-center justify-between" space="xs">
                          <Text
                            size="sm"
                            bold
                            className="flex-1 text-foreground"
                            numberOfLines={1}
                          >
                            {getTitle(candidate)}
                          </Text>
                          {isSelected ? (
                            <Text size="2xs" bold className="text-primary">
                              Selected
                            </Text>
                          ) : null}
                        </HStack>
                        <Text size="xs" className="text-muted-foreground" numberOfLines={1}>
                          {meta}
                        </Text>
                        <Text
                          size="xs"
                          className="text-muted-foreground/90"
                          numberOfLines={2}
                        >
                          {overview || 'No synopsis available.'}
                        </Text>
                      </VStack>
                    </HStack>
                  </Focusable>
                );
              })}
            </ScrollView>
          </Box>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  scrim: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.75)',
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: 18,
  },
  sheetWrap: {
    width: '100%',
    maxWidth: 460,
  },
  list: {
    gap: 8,
    paddingBottom: 4,
  },
});
