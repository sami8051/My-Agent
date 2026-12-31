import React from 'react';
import { Platform, ScrollView, Text, View, type TextStyle } from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing } from '../theme/tokens';
import { directionStyle, isPersianText, listLayout, quoteLayout } from '../lib/direction';
import { noteSidewaysTouch } from '../lib/sideways-scroll';
import { splitMentions } from '../lib/text-extras';
import {
  inlineText,
  parseMarkdown,
  taskItem,
  type Block,
  type Inline,
  type TableAlign,
} from '../lib/markdown';
import { pictureFromMarkdown, type PictureContext, type PictureDescriptor } from '../lib/picture';
import { openServerLink } from './ui';
import { ChatMedia } from './ChatMedia';
import { useApp } from '../state/AppProvider';

const MONO = Platform.select({ android: 'monospace', ios: 'Menlo', default: 'monospace' });

function fontFor(text: string, base: string): string {
  return isPersianText(text) ? fonts.persian : base;
}

function InlineText({
  tokens,
  size = 16,
  lineHeight = 25,
  color,
  weight = 'regular',
}: {
  tokens: Inline[];
  size?: number;
  lineHeight?: number;
  color?: string;
  weight?: 'regular' | 'medium' | 'semibold';
}) {
  const { colors } = useTheme();
  const { api, bots } = useApp();
  const plain = inlineText(tokens);
  const dir = directionStyle(plain);
  const baseFamily =
    weight === 'semibold' ? fonts.semibold : weight === 'medium' ? fonts.medium : fonts.body;
  const family = fontFor(plain, baseFamily);
  const textColor = color ?? colors.ink;
  const base: TextStyle = {
    fontSize: size,
    lineHeight,
    color: textColor,
    fontFamily: family,
    writingDirection: dir.writingDirection,
    textAlign: dir.textAlign,
  };
  return (
    <Text style={base}>
      {tokens.map((token, index) => {
        if (token.type === 'code') {
          return (
            <Text
              key={index}
              style={{
                fontFamily: MONO,
                fontSize: size - 2,
                color: colors.ink,
                backgroundColor: colors.surfaceSage,
              }}
            >
              {` ${token.text} `}
            </Text>
          );
        }
        if (token.type === 'bold') {
          return (
            <Text key={index} style={{ fontFamily: fontFor(token.text, fonts.semibold) }}>
              {token.text}
            </Text>
          );
        }
        if (token.type === 'italic') {
          return (
            <Text key={index} style={{ fontStyle: 'italic' }}>
              {token.text}
            </Text>
          );
        }
        if (token.type === 'link') {
          return (
            <Text
              key={index}
              accessibilityRole="link"
              accessibilityLabel={`Link: ${token.text}`}
              onPress={() => {
                void api.linkPreviewOpened(token.href, 'text').catch(() => undefined);
                void openServerLink(token.href);
              }}
              style={{ color: colors.accent, textDecorationLine: 'underline' }}
            >
              {token.text}
            </Text>
          );
        }
        return (
          <Text key={index}>
            {splitMentions(token.text, bots).map((part, partIndex) =>
              part.botId ? (
                <Text key={partIndex} style={{ color: colors.accent, fontFamily: fonts.semibold }}>
                  {part.text}
                </Text>
              ) : (
                part.text
              ),
            )}
          </Text>
        );
      })}
    </Text>
  );
}

function InlineWithPictures({
  tokens,
  size,
  lineHeight,
  color,
  weight,
  pictureContext,
  onPicturePress,
}: {
  tokens: Inline[];
  size?: number;
  lineHeight?: number;
  color?: string;
  weight?: 'regular' | 'medium' | 'semibold';
  pictureContext?: PictureContext;
  onPicturePress?: (picture: PictureDescriptor) => void;
}) {
  const hasImage = tokens.some((token) => token.type === 'image');
  if (!hasImage) {
    return <InlineText tokens={tokens} size={size} lineHeight={lineHeight} color={color} weight={weight} />;
  }
  const pieces: React.ReactNode[] = [];
  let textRun: Inline[] = [];
  const flush = (key: string) => {
    if (!textRun.length) return;
    pieces.push(<InlineText key={key} tokens={textRun} size={size} lineHeight={lineHeight} color={color} weight={weight} />);
    textRun = [];
  };
  tokens.forEach((token, index) => {
    if (token.type !== 'image') {
      textRun.push(token);
      return;
    }
    flush(`text-${index}`);
    const picture = pictureContext ? pictureFromMarkdown(token.href, token.text, pictureContext) : null;
    if (picture && onPicturePress) {
      pieces.push(
        <View key={`image-${index}`} style={{ marginVertical: spacing.xs }}>
          <ChatMedia item={{ kind: 'picture', picture }} onPress={() => onPicturePress(picture)} />
        </View>,
      );
    } else {
      pieces.push(
        <Text key={`alt-${index}`} style={{ color }}>
          {token.text}
        </Text>,
      );
    }
  });
  flush('text-end');
  return <View style={{ gap: 2 }}>{pieces}</View>;
}

function alignFor(align: TableAlign): TextStyle['textAlign'] {
  if (align === 'center') return 'center';
  if (align === 'right') return 'right';
  if (align === 'left') return 'left';
  return undefined;
}

function TableBlock({ block }: { block: Extract<Block, { type: 'table' }> }) {
  const { colors } = useTheme();
  const columns = Math.max(block.header.length, ...block.rows.map((row) => row.length));
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ marginVertical: spacing.xs }}
      onTouchStart={() => noteSidewaysTouch(true)}
      onTouchEnd={() => noteSidewaysTouch(false)}
      onTouchCancel={() => noteSidewaysTouch(false)}
    >
      <View style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, overflow: 'hidden' }}>
        <View style={{ flexDirection: 'row', backgroundColor: colors.surfaceSage }}>
          {Array.from({ length: columns }, (_, index) => {
            const cell = block.header[index] ?? '';
            const align = block.aligns[index] ?? null;
            const dir = directionStyle(cell);
            return (
              <View
                key={index}
                style={{
                  minWidth: 110,
                  paddingHorizontal: spacing.md,
                  paddingVertical: spacing.sm,
                  borderRightWidth: index < columns - 1 ? hairline : 0,
                  borderColor: colors.line,
                }}
              >
                <Text
                  style={{
                    fontSize: 14,
                    lineHeight: 20,
                    fontFamily: fontFor(cell, fonts.semibold),
                    color: colors.ink,
                    writingDirection: dir.writingDirection,
                    textAlign: alignFor(align) ?? dir.textAlign,
                  }}
                >
                  {cell}
                </Text>
              </View>
            );
          })}
        </View>
        {block.rows.map((row, rowIndex) => (
          <View
            key={rowIndex}
            style={{
              flexDirection: 'row',
              borderTopWidth: hairline,
              borderColor: colors.line,
              backgroundColor: rowIndex % 2 === 1 ? colors.surface : colors.background,
            }}
          >
            {Array.from({ length: columns }, (_, index) => {
              const cell = row[index] ?? '';
              const align = block.aligns[index] ?? null;
              const dir = directionStyle(cell);
              return (
                <View
                  key={index}
                  style={{
                    minWidth: 110,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    borderRightWidth: index < columns - 1 ? hairline : 0,
                    borderColor: colors.line,
                  }}
                >
                  <Text
                    style={{
                      fontSize: 14,
                      lineHeight: 20,
                      fontFamily: fontFor(cell, fonts.body),
                      color: colors.ink,
                      writingDirection: dir.writingDirection,
                      textAlign: alignFor(align) ?? dir.textAlign,
                    }}
                  >
                    {cell}
                  </Text>
                </View>
              );
            })}
          </View>
        ))}
      </View>
    </ScrollView>
  );
}

function BlockView({
  block,
  pictureContext,
  onPicturePress,
}: {
  block: Block;
  pictureContext?: PictureContext;
  onPicturePress?: (picture: PictureDescriptor) => void;
}) {
  const { colors } = useTheme();
  switch (block.type) {
    case 'paragraph':
      return (
        <View style={{ gap: 2 }}>
          {block.lines.map((line, index) => (
            <InlineWithPictures
              key={index}
              tokens={line}
              pictureContext={pictureContext}
              onPicturePress={onPicturePress}
            />
          ))}
        </View>
      );
    case 'heading':
      return (
        <View style={{ marginTop: spacing.xs }}>
          <InlineText
            tokens={block.inlines}
            size={block.level === 1 ? 20 : 18}
            lineHeight={block.level === 1 ? 26 : 24}
            weight="semibold"
          />
        </View>
      );
    case 'code':
      return (
        <View
          style={{
            backgroundColor: colors.surfaceSage,
            borderRadius: radii.card,
            borderWidth: hairline,
            borderColor: colors.line,
            padding: spacing.md,
          }}
        >
          {block.language ? (
            <Text style={{ fontSize: 12, lineHeight: 16, fontFamily: fonts.medium, color: colors.inkMuted, marginBottom: 6 }}>
              {block.language}
            </Text>
          ) : null}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            onTouchStart={() => noteSidewaysTouch(true)}
            onTouchEnd={() => noteSidewaysTouch(false)}
            onTouchCancel={() => noteSidewaysTouch(false)}
          >
            <Text
              selectable
              style={{
                fontFamily: MONO,
                fontSize: 14,
                lineHeight: 20,
                color: colors.ink,
                writingDirection: 'ltr',
                textAlign: 'left',
              }}
            >
              {block.code}
            </Text>
          </ScrollView>
        </View>
      );
    case 'list': {
      // Each point is placed by its own text, bullet/number included (TASK-19W 6):
      // a Persian point in an English list sits at the right with its bullet.
      return (
        <View style={{ gap: 4 }}>
          {block.items.map((item, index) => {
            const task = taskItem(item);
            const shown = task ? task.inlines : item;
            const layout = listLayout([inlineText(item)]);
            return (
              <View
                key={index}
                style={{
                  flexDirection: layout.flexDirection,
                  gap: layout.gap,
                  alignItems: 'flex-start',
                  paddingLeft: layout.paddingLeft,
                  paddingRight: layout.paddingRight,
                }}
              >
                {task ? (
                  <Text
                    style={{
                      fontSize: 16,
                      lineHeight: 25,
                      fontFamily: fonts.body,
                      color: task.checked ? colors.accent : colors.inkMuted,
                      minWidth: 18,
                      writingDirection: layout.direction,
                      textAlign: layout.textAlign,
                    }}
                  >
                    {task.checked ? '☑' : '☐'}
                  </Text>
                ) : (
                  <Text
                    style={{
                      fontSize: 16,
                      lineHeight: 25,
                      fontFamily: fonts.body,
                      color: colors.inkMuted,
                      minWidth: block.ordered ? 22 : 12,
                      writingDirection: layout.direction,
                      textAlign: layout.textAlign,
                    }}
                  >
                    {block.ordered ? `${index + 1}.` : '•'}
                  </Text>
                )}
                <View style={{ flex: 1 }}>
                  <InlineWithPictures
                    tokens={shown}
                    pictureContext={pictureContext}
                    onPicturePress={onPicturePress}
                  />
                </View>
              </View>
            );
          })}
        </View>
      );
    }
    case 'table':
      return <TableBlock block={block} />;
    case 'quote': {
      // RTL quotes put the line at the right.
      const quote = quoteLayout(inlineText(block.inlines));
      return (
        <View
          style={{
            backgroundColor: colors.surfaceSage,
            borderRadius: radii.card,
            borderLeftWidth: quote.borderLeftWidth,
            borderRightWidth: quote.borderRightWidth,
            borderColor: colors.line,
            paddingLeft: spacing.md + quote.paddingLeft,
            paddingRight: spacing.md + quote.paddingRight,
            paddingVertical: spacing.sm,
            alignItems: quote.rtl ? 'flex-end' : 'stretch',
          }}
        >
          <InlineText tokens={block.inlines} color={colors.inkMuted} />
        </View>
      );
    }
    case 'hr':
      return <View style={{ height: hairline, backgroundColor: colors.line, marginVertical: spacing.sm }} />;
    default:
      return null;
  }
}

/** Markdown text with code blocks, tables and links. Persian paragraphs get Vazirmatn and RTL. */
export function Markdown({
  text,
  pictureContext,
  onPicturePress,
}: {
  text: string;
  pictureContext?: PictureContext;
  onPicturePress?: (picture: PictureDescriptor) => void;
}) {
  const blocks = React.useMemo(() => parseMarkdown(text), [text]);
  return (
    <View style={{ gap: spacing.sm }}>
      {blocks.map((block, index) => (
        <BlockView
          key={index}
          block={block}
          pictureContext={pictureContext}
          onPicturePress={onPicturePress}
        />
      ))}
    </View>
  );
}
