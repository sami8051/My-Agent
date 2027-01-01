import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  ScrollView,
  Text,
  View,
  useWindowDimensions,
  type ListRenderItemInfo,
} from 'react-native';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { directionStyle, isPersianText, listItemLayout } from '../lib/direction';
import { clearPdfCache, inspectPdf, renderPdfPage, type PdfInfo, type PdfPageInfo, type RenderedPdfPage } from '../lib/document-viewer';
import type { DocBlock, DocRun, ParsedDocument, ParsedSlide, SlideItem } from '../lib/office-doc';
import { Button, ChoiceChip } from './ui';

function runFamily(run: DocRun, base: string): string {
  if (isPersianText(run.text)) return run.bold ? fonts.persianMedium : fonts.persian;
  return run.bold ? base : fonts.body;
}

// ---------------------------------------------------------------------------
// PDF viewer
// ---------------------------------------------------------------------------

const ZOOM_STEPS = [1, 1.5, 2] as const;

function PdfPageItem({
  localUri,
  page,
  baseWidth,
  zoom,
}: {
  localUri: string;
  page: PdfPageInfo;
  baseWidth: number;
  zoom: number;
}) {
  const { colors } = useTheme();
  const [rendered, setRendered] = useState<RenderedPdfPage | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const targetWidth = Math.round(baseWidth * zoom);
  const aspect = page.width > 0 && page.height > 0 ? page.width / page.height : 0.707;

  useEffect(() => {
    let cancelled = false;
    setFailed(null);
    setRendered(null);
    void renderPdfPage(localUri, page.index, targetWidth)
      .then((result) => {
        if (!cancelled) setRendered(result);
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailed(error instanceof Error ? error.message : 'This page could not be drawn.');
      });
    return () => {
      cancelled = true;
    };
  }, [localUri, page.index, targetWidth]);

  const cardWidth = Math.max(1, targetWidth);
  const pageCard = (
    <View
      style={{
        width: cardWidth,
        aspectRatio: aspect,
        backgroundColor: '#FFFFFF',
        borderRadius: radii.card,
        borderWidth: hairline,
        borderColor: colors.line,
        overflow: 'hidden',
      }}
    >
      {rendered ? (
        <Image
          source={{ uri: rendered.uri }}
          style={{ width: '100%', height: '100%' }}
          resizeMode="contain"
          accessibilityLabel={`Page ${page.index + 1}`}
          accessibilityRole="image"
        />
      ) : failed ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.md }}>
          <Text style={{ ...typeScale.caption, color: colors.error, textAlign: 'center' }}>{failed}</Text>
        </View>
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={colors.accent} accessibilityLabel={`Drawing page ${page.index + 1}`} />
        </View>
      )}
    </View>
  );

  return (
    <View style={{ alignItems: 'center', gap: spacing.xs, marginBottom: spacing.lg }}>
      {zoom > 1 ? (
        <ScrollView
          horizontal
          nestedScrollEnabled
          showsHorizontalScrollIndicator
          style={{ alignSelf: 'stretch' }}
          contentContainerStyle={{ paddingHorizontal: spacing.lg }}
        >
          {pageCard}
        </ScrollView>
      ) : (
        <View style={{ paddingHorizontal: spacing.lg }}>{pageCard}</View>
      )}
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Page {page.index + 1}</Text>
    </View>
  );
}

export function PdfDocumentView({
  localUri,
  onOpenExternal,
}: {
  localUri: string;
  onOpenExternal?: () => void;
}) {
  const { colors } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const [info, setInfo] = useState<PdfInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [pageIndex, setPageIndex] = useState(0);
  const [zoomIndex, setZoomIndex] = useState(0);
  const listRef = useRef<FlatList<PdfPageInfo>>(null);
  const baseWidth = Math.max(240, Math.min(720, windowWidth - spacing.lg * 2));
  const zoom = ZOOM_STEPS[zoomIndex] ?? 1;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setErrorCode(null);
    setInfo(null);
    setPageIndex(0);
    void inspectPdf(localUri)
      .then((result) => {
        if (cancelled) return;
        setInfo(result);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (cancelled) return;
        const code =
          caught && typeof caught === 'object' && 'code' in caught
            ? String((caught as { code?: unknown }).code ?? '')
            : '';
        setErrorCode(code || null);
        setError(
          caught instanceof Error && caught.message
            ? caught.message
            : 'This PDF could not be opened. It may be damaged or not a PDF file.',
        );
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [localUri]);

  useEffect(
    () => () => {
      void clearPdfCache();
    },
    [],
  );

  const pages = info?.pages ?? [];
  const pageCount = info?.pageCount ?? 0;
  const shownPage = pages.length > 0 ? Math.min(pageIndex, pages.length - 1) : 0;
  const goTo = useCallback(
    (next: number) => {
      if (pages.length === 0) return;
      const clamped = Math.max(0, Math.min(pages.length - 1, next));
      setPageIndex(clamped);
      try {
        listRef.current?.scrollToIndex({ index: clamped, animated: true });
      } catch {
        // The list may not be measured yet; the page number still updates.
      }
    },
    [pages.length],
  );
  const onViewableItemsChanged = useRef(
    ({ viewableItems }: { viewableItems: Array<{ isViewable?: boolean; index?: number | null }> }) => {
      const first = viewableItems.find((item) => item.isViewable && typeof item.index === 'number');
      if (first && typeof first.index === 'number') setPageIndex(first.index);
    },
  ).current;
  const viewabilityConfig = useRef({ itemVisiblePercentThreshold: 30 }).current;

  if (loading) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.md }}>
        <ActivityIndicator color={colors.accent} accessibilityLabel="Opening PDF" />
        <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>Opening PDF…</Text>
      </View>
    );
  }

  if (error || !info) {
    const password = errorCode === 'PDF_PASSWORD_REQUIRED';
    return (
      <View style={{ padding: spacing.lg }}>
        <View
          accessibilityRole="alert"
          style={{
            borderWidth: hairline,
            borderColor: colors.line,
            borderRadius: radii.card,
            backgroundColor: colors.surface,
            padding: spacing.lg,
            gap: spacing.md,
          }}
        >
          <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: fonts.medium }}>
            {password ? 'This PDF is password-protected' : 'This PDF could not be opened'}
          </Text>
          <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
            {error ?? 'This PDF could not be opened. It may be damaged or not a PDF file.'}
          </Text>
          {onOpenExternal ? (
            <Button label="Open in another app" variant="outline" fullWidth={false} onPress={onOpenExternal} />
          ) : null}
        </View>
      </View>
    );
  }

  return (
    <View style={{ flex: 1 }}>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: spacing.sm,
          paddingHorizontal: spacing.lg,
          paddingVertical: spacing.sm,
          borderBottomWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.background,
        }}
      >
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.medium }}>
          Page {shownPage + 1} of {pageCount}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Zoom out"
            accessibilityState={{ disabled: zoomIndex === 0 }}
            disabled={zoomIndex === 0}
            onPress={() => setZoomIndex((value) => Math.max(0, value - 1))}
            style={{
              minWidth: 44,
              minHeight: 44,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radii.pill,
              borderWidth: hairline,
              borderColor: colors.line,
              opacity: zoomIndex === 0 ? 0.45 : 1,
            }}
          >
            <Text style={{ ...typeScale.message, color: colors.ink }}>−</Text>
          </Pressable>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted, minWidth: 42, textAlign: 'center' }}>
            {Math.round(zoom * 100)}%
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Zoom in"
            accessibilityState={{ disabled: zoomIndex === ZOOM_STEPS.length - 1 }}
            disabled={zoomIndex === ZOOM_STEPS.length - 1}
            onPress={() => setZoomIndex((value) => Math.min(ZOOM_STEPS.length - 1, value + 1))}
            style={{
              minWidth: 44,
              minHeight: 44,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: radii.pill,
              borderWidth: hairline,
              borderColor: colors.line,
              opacity: zoomIndex === ZOOM_STEPS.length - 1 ? 0.45 : 1,
            }}
          >
            <Text style={{ ...typeScale.message, color: colors.ink }}>+</Text>
          </Pressable>
        </View>
        {pageCount > 1 ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Previous page"
              accessibilityState={{ disabled: shownPage <= 0 }}
              disabled={shownPage <= 0}
              onPress={() => goTo(shownPage - 1)}
              style={{
                minHeight: 44,
                minWidth: 52,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                opacity: shownPage <= 0 ? 0.45 : 1,
              }}
            >
              <Text style={{ ...typeScale.caption, color: colors.ink, fontFamily: fonts.medium }}>Prev</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Next page"
              accessibilityState={{ disabled: shownPage >= pages.length - 1 }}
              disabled={shownPage >= pages.length - 1}
              onPress={() => goTo(shownPage + 1)}
              style={{
                minHeight: 44,
                minWidth: 52,
                alignItems: 'center',
                justifyContent: 'center',
                borderRadius: radii.card,
                borderWidth: hairline,
                borderColor: colors.line,
                opacity: shownPage >= pages.length - 1 ? 0.45 : 1,
              }}
            >
              <Text style={{ ...typeScale.caption, color: colors.ink, fontFamily: fonts.medium }}>Next</Text>
            </Pressable>
          </View>
        ) : null}
      </View>
      <FlatList
        ref={listRef}
        style={{ flex: 1, backgroundColor: colors.background }}
        contentContainerStyle={{ paddingTop: spacing.lg }}
        data={pages}
        keyExtractor={(page) => String(page.index)}
        renderItem={({ item }: ListRenderItemInfo<PdfPageInfo>) => (
          <PdfPageItem localUri={localUri} page={item} baseWidth={baseWidth} zoom={zoom} />
        )}
        extraData={`${zoom}:${baseWidth}`}
        windowSize={5}
        initialNumToRender={2}
        maxToRenderPerBatch={2}
        removeClippedSubviews
        onViewableItemsChanged={onViewableItemsChanged}
        viewabilityConfig={viewabilityConfig}
        onScrollToIndexFailed={() => undefined}
      />
    </View>
  );
}

// ---------------------------------------------------------------------------
// Rich documents (.docx, .odt, .rtf)
// ---------------------------------------------------------------------------

function RunsText({
  runs,
  color,
  size = 16,
  lineHeight = 25,
  base = fonts.body,
}: {
  runs: DocRun[];
  color: string;
  size?: number;
  lineHeight?: number;
  base?: string;
}) {
  const plain = runs.map((run) => run.text).join('');
  const dir = directionStyle(plain);
  const family = isPersianText(plain) ? fonts.persian : base;
  return (
    <Text
      selectable
      style={{
        fontSize: size,
        lineHeight,
        color,
        fontFamily: family,
        writingDirection: dir.writingDirection,
        textAlign: dir.textAlign,
      }}
    >
      {runs.map((run, index) => (
        <Text
          key={index}
          style={{
            fontFamily: runFamily(run, fonts.semibold),
            fontStyle: run.italic ? 'italic' : 'normal',
            textDecorationLine: run.underline ? 'underline' : 'none',
          }}
        >
          {run.text}
        </Text>
      ))}
    </Text>
  );
}

function RichTable({ rows }: { rows: string[][] }) {
  const { colors } = useTheme();
  const columns = Math.max(1, ...rows.map((row) => row.length));
  return (
    <ScrollView
      horizontal
      nestedScrollEnabled
      showsHorizontalScrollIndicator
      style={{ marginVertical: spacing.xs }}
    >
      <View style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, overflow: 'hidden' }}>
        {rows.map((row, rowIndex) => (
          <View
            key={rowIndex}
            style={{
              flexDirection: 'row',
              backgroundColor: rowIndex === 0 ? colors.surfaceSage : colors.surface,
              borderTopWidth: rowIndex === 0 ? 0 : hairline,
              borderColor: colors.line,
            }}
          >
            {Array.from({ length: columns }, (_, columnIndex) => {
              const cell = row[columnIndex] ?? '';
              const dir = directionStyle(cell);
              return (
                <View
                  key={columnIndex}
                  style={{
                    minWidth: 110,
                    maxWidth: 240,
                    paddingHorizontal: spacing.md,
                    paddingVertical: spacing.sm,
                    borderRightWidth: columnIndex < columns - 1 ? hairline : 0,
                    borderColor: colors.line,
                  }}
                >
                  <Text
                    selectable
                    style={{
                      ...typeScale.secondary,
                      color: colors.ink,
                      fontFamily: isPersianText(cell)
                        ? fonts.persianMedium
                        : rowIndex === 0
                          ? fonts.semibold
                          : fonts.body,
                      writingDirection: dir.writingDirection,
                      textAlign: dir.textAlign,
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

function RichHeading({ level, text }: { level: 1 | 2 | 3 | 4; text: string }) {
  const { colors } = useTheme();
  const dir = directionStyle(text);
  const persian = isPersianText(text);
  const sizes: Record<1 | 2 | 3 | 4, { fontSize: number; lineHeight: number }> = {
    1: { fontSize: 24, lineHeight: 30 },
    2: { fontSize: 21, lineHeight: 27 },
    3: { fontSize: 18, lineHeight: 24 },
    4: { fontSize: 16, lineHeight: 22 },
  };
  const size = sizes[level];
  const family = persian
    ? fonts.persianMedium
    : level <= 2
      ? fonts.titleMedium
      : fonts.semibold;
  return (
    <Text
      selectable
      accessibilityRole="header"
      style={{
        ...size,
        color: colors.ink,
        fontFamily: family,
        writingDirection: dir.writingDirection,
        textAlign: dir.textAlign,
      }}
    >
      {text}
    </Text>
  );
}

function RichBlock({ block, orderedNumber }: { block: DocBlock; orderedNumber: number }) {
  const { colors } = useTheme();
  if (block.kind === 'heading') return <RichHeading level={block.level} text={block.text} />;
  if (block.kind === 'paragraph') {
    return (
      <View style={{ gap: 4 }}>
        <RunsText runs={block.runs} color={colors.ink} />
      </View>
    );
  }
  if (block.kind === 'listItem') {
    const plain = block.runs.map((run) => run.text).join('');
    const layout = listItemLayout(plain);
    const orderedLabel = block.ordered ? `${orderedNumber}.` : '•';
    return (
      <View
        style={{
          flexDirection: layout.flexDirection,
          gap: layout.gap,
          alignItems: 'flex-start',
          paddingLeft: layout.paddingLeft + block.level * 14,
          paddingRight: layout.paddingRight + block.level * 14,
        }}
      >
        <Text
          style={{
            ...typeScale.message,
            color: colors.inkMuted,
            fontFamily: fonts.body,
            minWidth: block.ordered ? 22 : 12,
            writingDirection: layout.direction,
            textAlign: layout.textAlign,
          }}
        >
          {orderedLabel}
        </Text>
        <View style={{ flex: 1 }}>
          <RunsText runs={block.runs} color={colors.ink} />
        </View>
      </View>
    );
  }
  if (block.kind === 'table') return <RichTable rows={block.rows} />;
  return <View style={{ height: hairline, backgroundColor: colors.line, marginVertical: spacing.sm }} />;
}

export function RichDocumentView({ document }: { document: ParsedDocument }) {
  const { colors } = useTheme();
  if (!document.blocks.length) {
    return (
      <View
        style={{
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.lg,
        }}
      >
        <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
          This document has no readable text inside My Agent.
        </Text>
      </View>
    );
  }
  return (
    <View style={{ gap: spacing.md }}>
      <View
        style={{
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.lg,
          gap: spacing.md,
        }}
      >
        {document.blocks.map((block, index) => {
          let orderedNumber = 0;
          if (block.kind === 'listItem' && block.ordered) {
            orderedNumber = 1;
            for (let prev = index - 1; prev >= 0; prev -= 1) {
              const earlier = document.blocks[prev];
              if (earlier && earlier.kind === 'listItem' && earlier.ordered && earlier.level === block.level) {
                orderedNumber += 1;
              } else {
                break;
              }
            }
          }
          return <RichBlock key={index} block={block} orderedNumber={orderedNumber} />;
        })}
      </View>
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
        {document.wordCount} {document.wordCount === 1 ? 'word' : 'words'}
        {document.truncated ? ' · Only the beginning is shown.' : ''}
      </Text>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Spreadsheets (.xlsx, .ods, .csv, .tsv)
// ---------------------------------------------------------------------------

export interface SheetData {
  name: string;
  rows: string[][];
  rowCount?: number;
  colCount?: number;
  truncated?: boolean;
}

export function SpreadsheetView({ sheets, label }: { sheets: SheetData[]; label?: string }) {
  const { colors } = useTheme();
  const [active, setActive] = useState(0);
  useEffect(() => {
    setActive((current) => Math.min(current, Math.max(0, sheets.length - 1)));
  }, [sheets.length]);
  if (!sheets.length) {
    return (
      <View
        style={{
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.lg,
        }}
      >
        <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>This table is empty.</Text>
      </View>
    );
  }
  const safeIndex = Math.min(Math.max(0, active), sheets.length - 1);
  const sheet = sheets[safeIndex]!;
  const rows = sheet.rows;
  const rowCount = sheet.rowCount ?? rows.length;
  const colCount = sheet.colCount ?? rows.reduce((max, row) => Math.max(max, row.length), 0);
  const truncated = sheets.some((entry) => entry.truncated);
  return (
    <View style={{ gap: spacing.sm }}>
      {sheets.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          {sheets.map((entry, index) => (
            <ChoiceChip
              key={`${entry.name}:${index}`}
              label={entry.name || `Sheet ${index + 1}`}
              selected={index === safeIndex}
              onPress={() => setActive(index)}
            />
          ))}
        </ScrollView>
      ) : null}
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
        {label ? `${label} · ` : ''}
        {rowCount} {rowCount === 1 ? 'row' : 'rows'} · {colCount} {colCount === 1 ? 'column' : 'columns'}
        {truncated ? ' · Only part of this sheet is shown.' : ''}
      </Text>
      <ScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator
        style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, backgroundColor: colors.surface }}
      >
        <View>
          {rows.length === 0 ? (
            <View style={{ padding: spacing.lg }}>
              <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>No rows.</Text>
            </View>
          ) : (
            rows.map((row, rowIndex) => (
              <View
                key={rowIndex}
                style={{
                  flexDirection: 'row',
                  backgroundColor: rowIndex === 0 ? colors.surfaceSage : rowIndex % 2 === 1 ? colors.surface : colors.background,
                  borderTopWidth: rowIndex === 0 ? 0 : hairline,
                  borderColor: colors.line,
                }}
              >
                {Array.from({ length: Math.max(colCount, row.length, 1) }, (_, columnIndex) => {
                  const cell = row[columnIndex] ?? '';
                  const dir = directionStyle(cell);
                  const header = rowIndex === 0;
                  return (
                    <View
                      key={columnIndex}
                      style={{
                        minWidth: 120,
                        maxWidth: 260,
                        paddingHorizontal: spacing.sm,
                        paddingVertical: spacing.sm,
                        borderRightWidth: hairline,
                        borderColor: colors.line,
                      }}
                    >
                      <Text
                        selectable
                        numberOfLines={4}
                        style={{
                          ...typeScale.caption,
                          color: header ? colors.ink : colors.inkMuted,
                          fontFamily: isPersianText(cell)
                            ? header
                              ? fonts.persianMedium
                              : fonts.persian
                            : header
                              ? fonts.semibold
                              : fonts.body,
                          writingDirection: dir.writingDirection,
                          textAlign: dir.textAlign,
                        }}
                      >
                        {cell}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Slides (.pptx, .odp)
// ---------------------------------------------------------------------------

function SlideItemView({ item }: { item: SlideItem }) {
  const { colors } = useTheme();
  if (item.kind === 'table') {
    return <RichTable rows={item.rows} />;
  }
  const dir = directionStyle(item.text);
  const textStyle = {
    ...typeScale.message,
    color: colors.ink,
    fontFamily: isPersianText(item.text) ? fonts.persian : fonts.body,
    writingDirection: dir.writingDirection,
    textAlign: dir.textAlign,
  } as const;
  if (item.kind === 'bullet') {
    const layout = listItemLayout(item.text);
    return (
      <View
        style={{
          flexDirection: layout.flexDirection,
          gap: layout.gap,
          alignItems: 'flex-start',
          paddingLeft: layout.paddingLeft + (item.level ?? 0) * 14,
          paddingRight: layout.paddingRight,
        }}
      >
        <Text style={{ ...typeScale.message, color: colors.accent, fontFamily: fonts.body }}>•</Text>
        <Text selectable style={[textStyle, { flex: 1 }]}>
          {item.text}
        </Text>
      </View>
    );
  }
  return (
    <Text selectable style={textStyle}>
      {item.text}
    </Text>
  );
}

function SlideCard({
  slide,
  total,
  minHeight,
}: {
  slide: ParsedSlide;
  total: number;
  minHeight: number;
}) {
  const { colors } = useTheme();
  const [notesOpen, setNotesOpen] = useState(false);
  const titleDir = directionStyle(slide.title || `Slide ${slide.number}`);
  return (
    <View
      style={{
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        backgroundColor: colors.surface,
        padding: spacing.lg,
        gap: spacing.md,
        minHeight,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <View
          style={{
            paddingHorizontal: spacing.sm,
            paddingVertical: 2,
            borderRadius: radii.pill,
            backgroundColor: colors.surfaceSage,
          }}
        >
          <Text style={{ ...typeScale.caption, color: colors.ink, fontFamily: fonts.semibold }}>
            {slide.number} / {total}
          </Text>
        </View>
      </View>
      <Text
        selectable
        accessibilityRole="header"
        style={{
          fontSize: 22,
          lineHeight: 28,
          color: colors.ink,
          fontFamily: isPersianText(slide.title) ? fonts.persianMedium : fonts.titleMedium,
          writingDirection: titleDir.writingDirection,
          textAlign: titleDir.textAlign,
        }}
      >
        {slide.title || `Slide ${slide.number}`}
      </Text>
      {slide.items.length > 0 ? (
        <View style={{ gap: spacing.sm }}>
          {slide.items.map((item, index) => (
            <SlideItemView key={index} item={item} />
          ))}
        </View>
      ) : null}
      {slide.notes ? (
        <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.sm }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={notesOpen ? 'Hide speaker notes' : 'Show speaker notes'}
            accessibilityState={{ expanded: notesOpen }}
            onPress={() => setNotesOpen((value) => !value)}
            style={{ minHeight: 44, justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.caption, color: colors.accent, fontFamily: fonts.semibold }}>
              Speaker notes {notesOpen ? '▴' : '▾'}
            </Text>
          </Pressable>
          {notesOpen ? (
            <View
              style={{
                backgroundColor: colors.surfaceSage,
                borderRadius: radii.card,
                padding: spacing.md,
              }}
            >
              <Text
                selectable
                style={{
                  ...typeScale.secondary,
                  color: colors.ink,
                  fontFamily: isPersianText(slide.notes) ? fonts.persian : fonts.body,
                  writingDirection: directionStyle(slide.notes).writingDirection,
                  textAlign: directionStyle(slide.notes).textAlign,
                }}
              >
                {slide.notes}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

export function SlidesView({ slides }: { slides: ParsedSlide[] }) {
  const { colors } = useTheme();
  const { width: windowWidth } = useWindowDimensions();
  const [index, setIndex] = useState(0);
  const [mode, setMode] = useState<'single' | 'all'>('single');
  const minHeight = Math.round(Math.max(160, Math.min(windowWidth, 720) - spacing.lg * 2) * (9 / 16));
  if (!slides.length) {
    return (
      <View
        style={{
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.lg,
        }}
      >
        <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
          This presentation has no slides My Agent can show.
        </Text>
      </View>
    );
  }
  const safeIndex = Math.min(Math.max(0, index), slides.length - 1);
  const current = slides[safeIndex]!;
  return (
    <View style={{ gap: spacing.md }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.sm }}>
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.medium }}>
          Slide {safeIndex + 1} of {slides.length}
        </Text>
        <View style={{ flexDirection: 'row', gap: spacing.xs }}>
          <ChoiceChip
            label="Prev"
            selected={false}
            onPress={() => setIndex(Math.max(0, safeIndex - 1))}
          />
          <ChoiceChip
            label="Next"
            selected={false}
            onPress={() => setIndex(Math.min(slides.length - 1, safeIndex + 1))}
          />
        </View>
        <View style={{ flexDirection: 'row', gap: spacing.xs }}>
          <ChoiceChip label="Single" selected={mode === 'single'} onPress={() => setMode('single')} />
          <ChoiceChip label="All slides" selected={mode === 'all'} onPress={() => setMode('all')} />
        </View>
      </View>
      {mode === 'single' ? (
        <SlideCard slide={current} total={slides.length} minHeight={minHeight} />
      ) : (
        <View style={{ gap: spacing.md }}>
          {slides.map((slide) => (
            <SlideCard key={slide.number} slide={slide} total={slides.length} minHeight={minHeight} />
          ))}
        </View>
      )}
    </View>
  );
}

