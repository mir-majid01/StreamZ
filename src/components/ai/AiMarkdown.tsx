import React from 'react';
import { Linking, Pressable, Share, StyleSheet, View } from 'react-native';
import { Share2 } from 'lucide-react-native';
import { Text } from '@/components/ui/text';

interface AiMarkdownProps {
  content: string;
  color?: string;
}

type Block =
  | { type: 'code'; lang: string; text: string }
  | { type: 'heading'; level: number; text: string }
  | { type: 'bullet'; text: string }
  | { type: 'paragraph'; text: string };

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let inCode = false;
  let codeLang = '';
  let codeLines: string[] = [];

  for (const line of lines) {
    const fence = line.match(/^```([\w+-]*)\s*$/);
    if (fence) {
      if (inCode) {
        blocks.push({ type: 'code', lang: codeLang, text: codeLines.join('\n') });
        inCode = false;
        codeLang = '';
        codeLines = [];
      } else {
        inCode = true;
        codeLang = fence[1] || '';
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) continue;
    const heading = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] });
      continue;
    }
    const bullet = trimmed.match(/^(?:[-*]|\d+\.)\s+(.+)$/);
    if (bullet) {
      blocks.push({ type: 'bullet', text: bullet[1] });
      continue;
    }
    blocks.push({ type: 'paragraph', text: trimmed });
  }
  if (inCode && codeLines.length) {
    blocks.push({ type: 'code', lang: codeLang, text: codeLines.join('\n') });
  }
  return blocks;
}

function renderInline(text: string, baseColor: string, keyPrefix: string): React.ReactNode[] {
  const rx = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https:\/\/[^)\s]+\))/g;
  const parts = text.split(rx);
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <Text key={key} selectable size="sm" bold style={{ color: baseColor }}>
          {part.slice(2, -2)}
        </Text>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <Text key={key} selectable size="xs" style={styles.inlineCode}>
          {part.slice(1, -1)}
        </Text>
      );
    }
    const link = part.match(/^\[([^\]]+)\]\((https:\/\/[^)\s]+)\)$/);
    if (link) {
      return (
        <Text
          key={key}
          size="sm"
          style={styles.link}
          onPress={() => {
            void Linking.openURL(link[2]).catch(() => undefined);
          }}
        >
          {link[1]}
        </Text>
      );
    }
    return part;
  });
}

export const AiMarkdown = ({ content, color = '#F3F4F6' }: AiMarkdownProps) => {
  const blocks = React.useMemo(() => parseBlocks(content), [content]);

  return (
    <View style={styles.wrap}>
      {blocks.map((block, idx) => {
        if (block.type === 'code') {
          return (
            <View key={idx} style={styles.codeBox}>
              <View style={styles.codeHeader}>
                <Text size="2xs" bold style={styles.codeLang}>
                  {block.lang ? block.lang.toUpperCase() : 'CODE'}
                </Text>
                <Pressable
                  onPress={() => void Share.share({ message: block.text }).catch(() => undefined)}
                  hitSlop={8}
                  style={styles.codeCopyBtn}
                >
                  <Share2 size={11} color="#D1D5DB" />
                  <Text size="2xs" style={{ color: '#D1D5DB' }}>
                    Share/Copy
                  </Text>
                </Pressable>
              </View>
              <Text selectable size="xs" style={styles.codeText}>
                {block.text}
              </Text>
            </View>
          );
        }
        if (block.type === 'heading') {
          return (
            <Text
              key={idx}
              selectable
              size={block.level === 1 ? 'md' : 'sm'}
              bold
              style={{ color: '#FFFFFF', marginTop: idx === 0 ? 0 : 4 }}
            >
              {block.text}
            </Text>
          );
        }
        if (block.type === 'bullet') {
          return (
            <View key={idx} style={styles.bulletRow}>
              <Text style={styles.bulletDot}>•</Text>
              <Text selectable size="sm" style={[styles.body, { color, flex: 1 }]}>
                {renderInline(block.text, color, `b${idx}`)}
              </Text>
            </View>
          );
        }
        return (
          <Text key={idx} selectable size="sm" style={[styles.body, { color }]}>
            {renderInline(block.text, color, `p${idx}`)}
          </Text>
        );
      })}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: { gap: 6 },
  body: { lineHeight: 20 },
  inlineCode: {
    fontFamily: 'monospace',
    backgroundColor: 'rgba(255,255,255,0.1)',
    color: '#FDE68A',
    borderRadius: 4,
  },
  link: {
    color: '#F87171',
    textDecorationLine: 'underline',
  },
  bulletRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
    paddingLeft: 2,
  },
  bulletDot: { color: '#E50914', fontSize: 15, lineHeight: 20 },
  codeBox: {
    backgroundColor: '#0C0C12',
    borderWidth: 1,
    borderColor: '#2A2A38',
    borderRadius: 10,
    overflow: 'hidden',
    marginVertical: 2,
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 6,
    backgroundColor: '#171722',
    borderBottomWidth: 1,
    borderBottomColor: '#242432',
  },
  codeLang: { color: '#9CA3AF', letterSpacing: 0.8 },
  codeCopyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  codeText: {
    fontFamily: 'monospace',
    color: '#E5E7EB',
    padding: 10,
    lineHeight: 17,
  },
});
