import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Check, Copy, ExternalLink } from 'lucide-react-native';
import { useTheme } from '../theme/ThemeProvider';
import { noteSidewaysTouch } from '../lib/sideways-scroll';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import type {
  AppsPresentation,
  BookingPresentation,
  ChartPresentation,
  ComparePresentation,
  DiagramPresentation,
  DraftPresentation,
  FactsPresentation,
  FlightsPresentation,
  ItemsPresentation,
  MapPresentation,
  Presentation,
  PresentationFact,
  ScheduleCardPresentation,
  ScheduleRunPresentation,
  SeatsPresentation,
} from '../api/types';
import { directionStyle, isPersianText } from '../lib/direction';
import { chartTextForm, fallbackCardText, flightsCardText, seatsCardText } from '../lib/cards';
import { formatDateTime } from '../lib/format';
import {
  pictureForPresentationImage,
  picturesFromPresentation,
  type PictureContext,
  type PictureDescriptor,
} from '../lib/picture';
import { registerPictureRow } from '../lib/picture-row';
import { registerVideoRow, videoFromPicture } from '../lib/video-row';
import type { VideoDescriptor } from '../lib/video';
import { VideoTile } from './VideoTile';
import { useApp } from '../state/AppProvider';
import { openServerLink, Button } from './ui';
import { Markdown } from './Markdown';
import { PictureImage } from './PictureImage';

function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function InlineValue({ text, muted }: { text: string; muted?: boolean }) {
  const { colors } = useTheme();
  const dir = directionStyle(text);
  return (
    <Text
      selectable
      style={{
        ...typeScale.secondary,
        color: muted ? colors.inkMuted : colors.ink,
        fontFamily: isPersianText(text) ? fonts.persian : fonts.body,
        writingDirection: dir.writingDirection,
        textAlign: dir.textAlign,
      }}
    >
      {text}
    </Text>
  );
}

function keyValueLines(value: unknown, depth: number): Array<{ key: string; value: unknown }> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  if (depth > 4) return [];
  const skip = new Set(['version', 'type', 'title', 'caption', 'sources', 'asOf']);
  return Object.entries(value as Record<string, unknown>)
    .filter(([key, entry]) => !skip.has(key) && entry !== undefined && entry !== null && entry !== '')
    .map(([key, entry]) => ({ key, value: entry }));
}

function GenericValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  const { colors } = useTheme();
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return <InlineValue text={value} />;
  if (typeof value === 'number' || typeof value === 'boolean') {
    return <InlineValue text={String(value)} />;
  }
  if (depth > 4) return null;
  if (Array.isArray(value)) {
    return (
      <View style={{ gap: 6 }}>
        {value.map((entry, index) =>
          typeof entry === 'string' || typeof entry === 'number' ? (
            <InlineValue key={index} text={String(entry)} />
          ) : (
            <View
              key={index}
              style={{
                borderTopWidth: index === 0 ? 0 : hairline,
                borderColor: colors.line,
                paddingTop: index === 0 ? 0 : 6,
                gap: 4,
              }}
            >
              <GenericValue value={entry} depth={depth + 1} />
            </View>
          ),
        )}
      </View>
    );
  }
  if (typeof value === 'object') {
    const entries = keyValueLines(value, depth);
    if (!entries.length) return null;
    return (
      <View style={{ gap: 4 }}>
        {entries.map((entry) => (
          <View key={entry.key} style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{humanizeKey(entry.key)}</Text>
            <GenericValue value={entry.value} depth={depth + 1} />
          </View>
        ))}
      </View>
    );
  }
  return null;
}

function FactRows({ facts, copyable }: { facts: PresentationFact[]; copyable?: boolean }) {
  const { colors } = useTheme();
  const [copied, setCopied] = React.useState<string | null>(null);
  const copyTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  React.useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );
  return (
    <View>
      {facts.map((fact, index) => (
        <View
          key={`${fact.label}-${index}`}
          style={{
            flexDirection: 'row',
            gap: spacing.md,
            paddingVertical: spacing.sm,
            borderTopWidth: index === 0 ? 0 : hairline,
            borderColor: colors.line,
            alignItems: 'flex-start',
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.inkMuted, width: '36%' }}>{fact.label}</Text>
          <View style={{ flex: 1, gap: 4 }}>
            <Text
              selectable
              style={{
                ...typeScale.secondary,
                color: colors.ink,
                fontFamily: fact.strong ? fonts.semibold : fonts.medium,
                writingDirection: directionStyle(fact.value).writingDirection,
                textAlign: directionStyle(fact.value).textAlign,
              }}
            >
              {fact.value}
            </Text>
          </View>
          {copyable || fact.copy ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Copy ${fact.label}`}
              onPress={() => {
                void Clipboard.setStringAsync(fact.value);
                setCopied(fact.value);
                if (copyTimer.current) clearTimeout(copyTimer.current);
                copyTimer.current = setTimeout(() => setCopied(null), 1500);
              }}
              style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}
            >
              {copied === fact.value ? (
                <Check size={22} color={colors.accent} strokeWidth={1.75} />
              ) : (
                <Copy size={22} color={colors.accent} strokeWidth={1.75} />
              )}
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function StatusChip({ label, tone }: { label: string; tone: 'new' | 'waiting' | 'done' | 'failed' }) {
  const { colors } = useTheme();
  const palette =
    tone === 'new'
      ? { bg: colors.attentionSurface, fg: colors.attention }
      : tone === 'failed'
        ? { bg: colors.errorSurface, fg: colors.error }
        : tone === 'done'
          ? { bg: colors.surfaceSage, fg: colors.ink }
          : { bg: colors.surfaceSage, fg: colors.inkMuted };
  return (
    <View style={{ alignSelf: 'flex-start', backgroundColor: palette.bg, borderRadius: radii.pill, paddingHorizontal: 10, paddingVertical: 2 }}>
      <Text style={{ ...typeScale.caption, color: palette.fg }}>{label}</Text>
    </View>
  );
}

function FactsBody({ value }: { value: FactsPresentation }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.sm }}>
      {value.status ? <StatusChip label={value.status.label} tone={value.status.tone} /> : null}
      {value.stats?.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.lg }}>
          {value.stats.map((stat, index) => (
            <View key={index} style={{ minWidth: 90 }}>
              <Text style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>{stat.value}</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{stat.label}</Text>
              {stat.sub ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{stat.sub}</Text> : null}
            </View>
          ))}
        </View>
      ) : null}
      {value.reference ? (
        <FactRows facts={[{ label: value.reference.label, value: value.reference.value, copy: true }]} />
      ) : null}
      {value.items?.length ? <FactRows facts={value.items} /> : null}
      {value.action ? (
        <Button
          label={value.action.label || 'Open link'}
          onPress={() => void openServerLink(value.action!.url)}
          variant="outline"
        />
      ) : null}
      {value.note ? <InlineValue text={value.note} muted /> : null}
    </View>
  );
}

function PresentationMedia({
  picture,
  width,
  height,
  onOpenPicture,
  onOpenVideo,
}: {
  picture: PictureDescriptor;
  width?: number;
  height?: number;
  onOpenPicture: (picture: PictureDescriptor) => void;
  onOpenVideo: (video: VideoDescriptor) => void;
}) {
  const { probeArtifactVideo } = useApp();
  const video = videoFromPicture(picture);
  const [probedVideo, setProbedVideo] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setProbedVideo(false);
    if (video || !picture.artifactId || picture.mimeType) return undefined;
    void probeArtifactVideo(picture.artifactId)
      .then((isVideo) => {
        if (!cancelled && isVideo) setProbedVideo(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [picture.id, picture.artifactId, picture.mimeType, video, probeArtifactVideo]);

  const resolvedVideo = video ?? (probedVideo ? videoFromPicture({ ...picture, mimeType: 'video/mp4' }) : null);
  if (resolvedVideo) {
    return (
      <VideoTile
        video={resolvedVideo}
        width={width ?? '100%'}
        height={height ?? 140}
        onPress={() => onOpenVideo(resolvedVideo)}
      />
    );
  }
  return (
    <PictureImage
      picture={picture}
      {...(width !== undefined ? { width } : {})}
      height={height ?? 140}
      onPress={() => onOpenPicture(picture)}
    />
  );
}

function ItemsBody({
  value,
  ctx,
  onOpen,
  onOpenVideo,
}: {
  value: ItemsPresentation;
  ctx: PictureContext;
  onOpen: (picture: PictureDescriptor) => void;
  onOpenVideo: (video: VideoDescriptor) => void;
}) {
  const { colors } = useTheme();
  const tiles = value.layout === 'tiles' && value.items.length <= 6;
  return (
    <View style={{ gap: spacing.sm }}>
      {value.label ? <InlineValue text={value.label} muted /> : null}
      <View style={tiles ? { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm } : { gap: 0 }}>
        {value.items.map((item, index) => {
          const image = (item as { image?: unknown }).image;
          const picture = image ? pictureForPresentationImage(image, ctx, item.title || 'Picture') : null;
          return (
          <View
            key={index}
            style={
              tiles
                ? {
                    width: '48%',
                    borderWidth: hairline,
                    borderColor: colors.line,
                    borderRadius: radii.card,
                    padding: spacing.md,
                    gap: 4,
                  }
                : {
                    paddingVertical: spacing.sm,
                    borderTopWidth: index === 0 ? 0 : hairline,
                    borderColor: colors.line,
                    gap: 4,
                  }
            }
          >
            {picture ? (
              <View style={{ marginBottom: 6 }}>
                <PresentationMedia
                  picture={picture}
                  width={tiles ? undefined : 220}
                  height={tiles ? 96 : 140}
                  onOpenPicture={onOpen}
                  onOpenVideo={onOpenVideo}
                />
              </View>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm }}>
              <View style={{ flex: 1, gap: 2 }}>
                <InlineValue text={`${value.ranked ? `${index + 1}. ` : ''}${item.title}`} />
                {item.sub ? <InlineValue text={item.sub} muted /> : null}
              </View>
              {item.value ? (
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{item.value}</Text>
                  {item.valueSub ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{item.valueSub}</Text> : null}
                </View>
              ) : null}
            </View>
            {item.badge || item.status ? (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {item.badge ? (
                  <View style={{ backgroundColor: colors.surfaceSage, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 2 }}>
                    <Text style={{ ...typeScale.caption, color: colors.ink }}>{item.badge}</Text>
                  </View>
                ) : null}
                {item.status ? <StatusChip label={item.status.label} tone={item.status.tone} /> : null}
              </View>
            ) : null}
            {item.tags?.length ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{item.tags.join(' · ')}</Text>
            ) : null}
            {item.route ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {[item.route.from.time, item.route.from.place].filter(Boolean).join(' ')} →{' '}
                {[item.route.to.time, item.route.to.place].filter(Boolean).join(' ')}
                {item.route.duration ? ` · ${item.route.duration}` : ''}
              </Text>
            ) : null}
            {item.warning ? (
              <Text style={{ ...typeScale.caption, color: colors.attention }}>{item.warning}</Text>
            ) : null}
            {item.detail ? <InlineValue text={item.detail} muted /> : null}
            {item.facts?.length ? <FactRows facts={item.facts} /> : null}
            {item.url ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={`Open ${item.title}`}
                onPress={() => void openServerLink(item.url!)}
                style={{ minHeight: 40, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.accent }}>Open</Text>
                <ExternalLink size={22} color={colors.accent} strokeWidth={1.75} />
              </Pressable>
            ) : null}
          </View>
          );
        })}
      </View>
      {(() => {
        const map = (value as unknown as { map?: { tiles?: unknown[] } }).map;
        const tiles = Array.isArray(map?.tiles) ? map.tiles : [];
        if (!tiles.length) return null;
        const drawn: PictureDescriptor[] = [];
        for (const tile of tiles) {
          const record = (tile ?? {}) as { artifactId?: unknown; alt?: unknown };
          const alt = typeof record.alt === 'string' && record.alt.trim() ? record.alt.trim() : 'Map';
          const picture = pictureForPresentationImage({ artifactId: record.artifactId, alt }, ctx, alt);
          if (picture && !drawn.some((entry) => entry.id === picture.id)) drawn.push(picture);
        }
        if (!drawn.length) return null;
        return (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: spacing.xs }}>
            {drawn.map((picture) => (
              <PictureImage
                key={picture.id}
                picture={picture}
                width={96}
                height={96}
                radius={radii.card}
                onPress={() => onOpen(picture)}
              />
            ))}
          </View>
        );
      })()}
      {value.note ? <InlineValue text={value.note} muted /> : null}
    </View>
  );
}

function CompareBody({
  value,
  ctx,
  onOpen,
  onOpenVideo,
}: {
  value: ComparePresentation;
  ctx: PictureContext;
  onOpen: (picture: PictureDescriptor) => void;
  onOpenVideo: (video: VideoDescriptor) => void;
}) {
  const { colors } = useTheme();
  const columns = value.columns.map((column) => (typeof column === 'string' ? { label: column } : column));
  return (
    <View style={{ gap: spacing.sm }}>
      {value.verdict ? <InlineValue text={value.verdict} /> : null}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        onTouchStart={() => noteSidewaysTouch(true)}
        onTouchEnd={() => noteSidewaysTouch(false)}
        onTouchCancel={() => noteSidewaysTouch(false)}
      >
        <View style={{ borderWidth: hairline, borderColor: colors.line, borderRadius: radii.card, overflow: 'hidden' }}>
          <View style={{ flexDirection: 'row', backgroundColor: colors.surfaceSage }}>
            <View style={{ width: 110, padding: spacing.sm }} />
            {columns.map((column, index) => {
              const image = (column as { image?: unknown }).image;
              const picture = image ? pictureForPresentationImage(image, ctx, column.label || 'Picture') : null;
              return (
              <View key={index} style={{ minWidth: 120, padding: spacing.sm, gap: 2 }}>
                {picture ? (
                  <View style={{ marginBottom: 4 }}>
                    <PresentationMedia picture={picture} width={104} height={74} onOpenPicture={onOpen} onOpenVideo={onOpenVideo} />
                  </View>
                ) : null}
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
                  {column.label}
                </Text>
                {column.sub ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{column.sub}</Text> : null}
                {index === value.winner ? (
                  <Text style={{ ...typeScale.caption, color: colors.accent }}>Pick</Text>
                ) : null}
              </View>
              );
            })}
          </View>
          {value.rows.map((row, rowIndex) => (
            <View
              key={rowIndex}
              style={{ flexDirection: 'row', borderTopWidth: hairline, borderColor: colors.line }}
            >
              <View style={{ width: 110, padding: spacing.sm, justifyContent: 'center' }}>
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{row.label}</Text>
              </View>
              {row.values.map((cell, index) => (
                <View key={index} style={{ minWidth: 120, padding: spacing.sm, justifyContent: 'center' }}>
                  <Text
                    style={{
                      ...typeScale.secondary,
                      color: row.best === index ? colors.accent : colors.ink,
                      fontFamily: row.best === index ? fonts.semibold : fonts.body,
                    }}
                  >
                    {cell}
                  </Text>
                </View>
              ))}
            </View>
          ))}
        </View>
      </ScrollView>
      {value.note ? <InlineValue text={value.note} muted /> : null}
    </View>
  );
}

function ScheduleBody({ value }: { value: ScheduleCardPresentation }) {
  const { colors } = useTheme();
  let lastDay: string | null = null;
  return (
    <View style={{ gap: spacing.xs }}>
      {value.items.map((item, index) => {
        const showDay = item.day && item.day !== lastDay;
        lastDay = item.day ?? lastDay;
        return (
          <View key={index} style={{ gap: spacing.xs }}>
            {showDay ? (
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, marginTop: spacing.xs }}>{item.day}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', gap: spacing.md, alignItems: 'flex-start' }}>
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, width: 92 }}>
                {[item.start, item.end].filter(Boolean).join('–')}
              </Text>
              <View style={{ flex: 1, gap: 2 }}>
                <InlineValue text={item.title} muted={item.quiet} />
                {item.detail ? <InlineValue text={item.detail} muted /> : null}
                {item.clash ? <Text style={{ ...typeScale.caption, color: colors.attention }}>Overlaps another item</Text> : null}
              </View>
            </View>
          </View>
        );
      })}
      {value.note ? <InlineValue text={value.note} muted /> : null}
    </View>
  );
}

function DraftBody({ value }: { value: DraftPresentation }) {
  const { colors } = useTheme();
  const statusText = value.status === 'draft' ? 'Draft, not sent' : value.status === 'sent' ? 'Sent' : 'Scheduled';
  return (
    <View style={{ gap: spacing.sm }}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        <StatusChip label={statusText} tone={value.status === 'draft' ? 'new' : 'done'} />
        {value.via ? <Text style={{ ...typeScale.caption, color: colors.inkMuted, alignSelf: 'center' }}>{value.via}</Text> : null}
        {value.when ? <Text style={{ ...typeScale.caption, color: colors.inkMuted, alignSelf: 'center' }}>{value.when}</Text> : null}
      </View>
      <FactRows
        facts={[
          ...(value.from ? [{ label: 'From', value: value.from }] : []),
          { label: 'To', value: value.to.join(', ') },
          ...(value.cc?.length ? [{ label: 'Cc', value: value.cc.join(', ') }] : []),
          ...(value.subject ? [{ label: 'Subject', value: value.subject }] : []),
          ...(value.attachments?.length ? [{ label: 'Attachments', value: value.attachments.join(', ') }] : []),
        ]}
      />
      <View style={{ backgroundColor: colors.surfaceSage, borderRadius: radii.card, padding: spacing.md }}>
        <Markdown text={value.body} />
      </View>
      {value.open ? (
        <Button label="Open in app" onPress={() => void openServerLink(value.open!)} variant="outline" />
      ) : null}
    </View>
  );
}

function ChartBody({ value }: { value: ChartPresentation }) {
  const { colors } = useTheme();
  const all = value.series.flatMap((series) => series.points.map((point) => point.value));
  const max = Math.max(1, ...all.map((entry) => Math.abs(entry)));
  return (
    <View accessible accessibilityRole="summary" accessibilityLabel={chartTextForm(value)} style={{ gap: spacing.sm }}>
      {value.series.map((series) => (
        <View key={series.id} style={{ gap: 6 }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{series.label}</Text>
          {series.points.map((point, index) => {
            const ratio = Math.max(0.02, Math.abs(point.value) / max);
            return (
              <View key={index} style={{ gap: 2 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm }}>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted, flex: 1 }}>{point.label}</Text>
                  <Text style={{ ...typeScale.caption, color: colors.ink }}>
                    {point.value}
                    {value.unit ? ` ${value.unit}` : ''}
                  </Text>
                </View>
                <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.surfaceSage }}>
                  <View
                    style={{
                      height: 6,
                      width: `${ratio * 100}%`,
                      borderRadius: 3,
                      backgroundColor: colors.accent,
                    }}
                  />
                </View>
              </View>
            );
          })}
        </View>
      ))}
      {value.xLabel || value.yLabel ? (
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {[value.yLabel, value.xLabel].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
    </View>
  );
}

function BookingBody({
  value,
  ctx,
  onOpen,
  onOpenVideo,
}: {
  value: BookingPresentation;
  ctx: PictureContext;
  onOpen: (picture: PictureDescriptor) => void;
  onOpenVideo: (video: VideoDescriptor) => void;
}) {
  const { colors } = useTheme();
  const rawPhotos: unknown[] = [];
  if (Array.isArray((value as unknown as { photos?: unknown[] }).photos)) {
    rawPhotos.push(...((value as unknown as { photos?: unknown[] }).photos ?? []));
  }
  if (Array.isArray((value as unknown as { alternatives?: unknown[] }).alternatives)) {
    for (const alternative of (value as unknown as { alternatives?: unknown[] }).alternatives ?? []) {
      if (alternative && typeof alternative === 'object') {
        const list = (alternative as { photos?: unknown }).photos;
        if (Array.isArray(list)) rawPhotos.push(...list);
      }
    }
  }
  const photos: Array<{ photo: unknown; picture: PictureDescriptor }> = [];
  for (const photo of rawPhotos) {
    const picture = pictureForPresentationImage(photo, ctx, 'Picture');
    if (picture && !photos.some((entry) => entry.picture.id === picture.id)) {
      photos.push({ photo, picture });
    }
  }
  return (
    <View style={{ gap: spacing.sm }}>
      {photos.length ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: spacing.sm }}
          onTouchStart={() => noteSidewaysTouch(true)}
          onTouchEnd={() => noteSidewaysTouch(false)}
          onTouchCancel={() => noteSidewaysTouch(false)}
        >
          {photos.map((entry, index) => (
            <PresentationMedia
              key={index}
              picture={entry.picture}
              width={140}
              height={96}
              onOpenPicture={onOpen}
              onOpenVideo={onOpenVideo}
            />
          ))}
        </ScrollView>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
        <InlineValue text={value.name} />
        <StatusChip
          label={value.status}
          tone={value.status === 'confirmed' ? 'done' : value.status === 'cancelled' ? 'failed' : 'waiting'}
        />
      </View>
      <FactRows facts={value.facts} />
      {value.rating ? (
        <View style={{ gap: 2 }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
            {value.rating.value}/{value.rating.scale} · {value.rating.sourceLabel}
            {value.rating.count ? ` · ${value.rating.count} reviews` : ''}
          </Text>
          {value.rating.summary ? <InlineValue text={value.rating.summary} muted /> : null}
        </View>
      ) : null}
      {value.notes?.map((note, index) => <InlineValue key={index} text={note} muted />)}
      {value.url ? <Button label="Open link" onPress={() => void openServerLink(value.url!)} variant="outline" /> : null}
    </View>
  );
}

function MapBody({ value }: { value: MapPresentation }) {
  const { colors } = useTheme();
  return (
    <View>
      {value.places.map((place, index) => (
        <View
          key={place.id}
          style={{
            paddingVertical: spacing.sm,
            borderTopWidth: index === 0 ? 0 : hairline,
            borderColor: colors.line,
            gap: 2,
          }}
        >
          <InlineValue text={place.name} />
          {place.description ? <InlineValue text={place.description} muted /> : null}
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            {place.latitude.toFixed(4)}, {place.longitude.toFixed(4)}
          </Text>
          {place.url ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`Open ${place.name} on the map`}
              onPress={() => void openServerLink(place.url!)}
              style={{ minHeight: 40, justifyContent: 'center', alignSelf: 'flex-start' }}
            >
              <Text style={{ ...typeScale.secondaryMedium, color: colors.accent }}>Open on map</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function DiagramBody({ value }: { value: DiagramPresentation }) {
  const { colors } = useTheme();
  const labelFor = (id: string) => value.nodes.find((node) => node.id === id)?.label ?? id;
  return (
    <View style={{ gap: 4 }}>
      {value.nodes.map((node) => (
        <View key={node.id} style={{ paddingVertical: 4 }}>
          <InlineValue text={node.label} />
          {node.detail ? <InlineValue text={node.detail} muted /> : null}
        </View>
      ))}
      {value.edges.length ? (
        <View style={{ gap: 2, marginTop: 4 }}>
          {value.edges.map((edge, index) => (
            <Text key={index} style={{ ...typeScale.caption, color: colors.inkMuted }}>
              {labelFor(edge.from)} → {labelFor(edge.to)}
              {edge.label ? ` (${edge.label})` : ''}
            </Text>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function ScheduleRunBody({ value }: { value: ScheduleRunPresentation }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <StatusChip label={value.outcome === 'ran' ? 'Ran' : 'Failed'} tone={value.outcome === 'ran' ? 'done' : 'failed'} />
      {value.reason ? <InlineValue text={value.reason} /> : null}
      {value.nextRunAt ? (
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
          Next run: {formatDateTime(value.nextRunAt)}
        </Text>
      ) : null}
    </View>
  );
}

const FLIGHT_STATUS_LABELS: Record<string, string> = {
  booked: 'Booked',
  option: 'Option',
  unknown: 'Status unknown',
};

function FlightsBody({ value }: { value: FlightsPresentation }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.sm }}>
      {(value.options ?? []).map((option, index) => (
        <View
          key={option.id || index}
          style={{
            borderTopWidth: index === 0 ? 0 : hairline,
            borderColor: colors.line,
            paddingTop: index === 0 ? 0 : spacing.sm,
            gap: spacing.xs,
          }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: spacing.sm }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold, flexShrink: 1 }}>
              {option.label || `Option ${index + 1}`}
            </Text>
            {option.recommended ? (
              <View style={{ backgroundColor: colors.surfaceSage, borderRadius: radii.pill, paddingHorizontal: 8, paddingVertical: 2 }}>
                <Text style={{ ...typeScale.caption, color: colors.ink }}>Recommended</Text>
              </View>
            ) : null}
            {option.status ? (
              <StatusChip
                label={FLIGHT_STATUS_LABELS[option.status] ?? option.status}
                tone={option.status === 'booked' ? 'done' : option.status === 'option' ? 'new' : 'waiting'}
              />
            ) : null}
            {option.price ? (
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{option.price}</Text>
            ) : null}
          </View>
          {option.bookingReference ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Booking {option.bookingReference}</Text>
          ) : null}
          {(option.journeys ?? []).map((journey, journeyIndex) => (
            <View key={journey.id || journeyIndex} style={{ gap: 4, marginTop: 4 }}>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {journey.label}
                {journey.duration ? ` · ${journey.duration}` : ''}
              </Text>
              {(journey.segments ?? []).map((segment, segmentIndex) => (
                <View
                  key={segmentIndex}
                  style={{
                    backgroundColor: colors.background,
                    borderRadius: radii.card,
                    borderWidth: hairline,
                    borderColor: colors.line,
                    padding: spacing.sm,
                    gap: 2,
                  }}
                >
                  <Text style={{ ...typeScale.secondary, color: colors.ink }} numberOfLines={1}>
                    {[segment.airline, segment.flightNumber].filter(Boolean).join(' ')}
                    {segment.cabin ? ` · ${segment.cabin}` : ''}
                  </Text>
                  <Text style={{ ...typeScale.secondary, color: colors.ink }} numberOfLines={1}>
                    {[segment.departure?.airport, segment.departure?.time, segment.departure?.date].filter(Boolean).join(' ')}
                    {' → '}
                    {[segment.arrival?.airport, segment.arrival?.time].filter(Boolean).join(' ')}
                  </Text>
                  {segment.duration || segment.aircraft ? (
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {[segment.duration, segment.aircraft].filter(Boolean).join(' · ')}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          ))}
          {option.baggage ? (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{option.baggage}</Text>
          ) : null}
          {option.url ? (
            <Pressable
              accessibilityRole="link"
              accessibilityLabel={`Open ${option.label || 'flight'}`}
              onPress={() => void openServerLink(option.url!)}
              style={{ minHeight: 48, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
            >
              <Text style={{ ...typeScale.secondaryMedium, color: colors.accent }}>Open</Text>
              <ExternalLink size={22} color={colors.accent} strokeWidth={1.75} />
            </Pressable>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function SeatsBody({ value }: { value: SeatsPresentation }) {
  const { colors } = useTheme();
  const recommended = value.recommended;
  return (
    <View style={{ gap: spacing.sm }}>
      {value.aircraft || value.flight || value.coverage ? (
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {[value.aircraft, value.flight, value.coverage?.description].filter(Boolean).join(' · ')}
        </Text>
      ) : null}
      {(value.sections ?? []).map((section) => (
        <View key={section.id} style={{ gap: spacing.xs }}>
          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
            {section.name}
            {section.deck ? ` (${section.deck})` : ''}
          </Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            onTouchStart={() => noteSidewaysTouch(true)}
            onTouchEnd={() => noteSidewaysTouch(false)}
            onTouchCancel={() => noteSidewaysTouch(false)}
          >
            <View style={{ gap: 4 }}>
              {(section.rows ?? []).map((row, rowIndex) => (
                <View key={`${row.label}-${rowIndex}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted, width: 26 }}>{row.label}</Text>
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {(row.groups ?? []).map((group, groupIndex) => (
                      <View key={groupIndex} style={{ flexDirection: 'row', gap: 3 }}>
                        {group.map((seat, seatIndex) => {
                          if (!seat) {
                            return <View key={seatIndex} style={{ width: 26, height: 26 }} />;
                          }
                          const isRecommended =
                            recommended?.sectionId === section.id && recommended.seatLabel === seat.label;
                          const free = seat.status === 'available';
                          return (
                            <View
                              key={seatIndex}
                              accessibilityLabel={`Seat ${seat.label}: ${seat.status}${isRecommended ? ', recommended' : ''}`}
                              style={{
                                width: 26,
                                height: 26,
                                borderRadius: 5,
                                borderWidth: isRecommended ? 2 : hairline,
                                borderColor: isRecommended
                                  ? colors.accent
                                  : free
                                    ? colors.line
                                    : colors.line,
                                backgroundColor: free ? colors.surfaceSage : colors.background,
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              <Text style={{ fontSize: 8, lineHeight: 10, color: free ? colors.ink : colors.inkMuted }}>
                                {seat.label.slice(-2)}
                              </Text>
                            </View>
                          );
                        })}
                      </View>
                    ))}
                  </View>
                </View>
              ))}
            </View>
          </ScrollView>
        </View>
      ))}
      {recommended ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
          <Check size={18} color={colors.accent} strokeWidth={1.75} />
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>Recommended seat: {recommended.seatLabel}</Text>
        </View>
      ) : null}
    </View>
  );
}

function AppsBody({ value }: { value: AppsPresentation }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: spacing.sm }}>
      <InlineValue text={`Connect ${value.services.join(', ')}`} />
      <Button label="Open Apps" onPress={() => router.push('/apps')} variant="primary" />
      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
        Sign in once. My Agent can then work with {value.services.join(', ')} for you.
      </Text>
    </View>
  );
}

/** Renders a rich card. Unknown card types get a readable generic layout and are never dropped. */
export function PresentationCard({
  presentation,
  messageContext,
}: {
  presentation: Presentation;
  messageContext?: PictureContext;
}) {
  const { colors } = useTheme();
  const { serverUrl, activeBotId, bots } = useApp();
  const value = presentation as Presentation & Record<string, unknown>;
  const did = value.type;
  const ctx: PictureContext =
    messageContext ?? {
      baseUrl: serverUrl,
      origin: activeBotId ? bots.find((bot) => bot.id === activeBotId)?.name ?? 'Chat' : 'Chat',
      botId: activeBotId,
      createdAt: null,
    };
  const openPicture = React.useCallback(
    (picture: PictureDescriptor) => {
      const pictures = picturesFromPresentation(presentation, ctx);
      if (!pictures.some((entry) => entry.id === picture.id)) return;
      const row = registerPictureRow({ pictures, source: 'card' });
      router.push({ pathname: '/image', params: { row: row.id, id: picture.id } });
    },
    [presentation, ctx],
  );
  const openVideo = React.useCallback(
    (video: VideoDescriptor) => {
      const videos = picturesFromPresentation(presentation, ctx)
        .map(videoFromPicture)
        .filter((entry): entry is VideoDescriptor => entry !== null);
      if (!videos.some((entry) => entry.id === video.id)) videos.push(video);
      const row = registerVideoRow({ videos, source: 'card' });
      router.push({ pathname: '/video', params: { row: row.id, id: video.id } });
    },
    [presentation, ctx],
  );
  let body: React.ReactNode = null;
  switch (did) {
    case 'facts':
      body = <FactsBody value={value as unknown as FactsPresentation} />;
      break;
    case 'items':
      body = <ItemsBody value={value as unknown as ItemsPresentation} ctx={ctx} onOpen={openPicture} onOpenVideo={openVideo} />;
      break;
    case 'compare':
      body = <CompareBody value={value as unknown as ComparePresentation} ctx={ctx} onOpen={openPicture} onOpenVideo={openVideo} />;
      break;
    case 'schedule':
      body = <ScheduleBody value={value as unknown as ScheduleCardPresentation} />;
      break;
    case 'draft':
      body = <DraftBody value={value as unknown as DraftPresentation} />;
      break;
    case 'chart':
      body = <ChartBody value={value as unknown as ChartPresentation} />;
      break;
    case 'booking':
      body = <BookingBody value={value as unknown as BookingPresentation} ctx={ctx} onOpen={openPicture} onOpenVideo={openVideo} />;
      break;
    case 'map':
      body = <MapBody value={value as unknown as MapPresentation} />;
      break;
    case 'diagram':
      body = <DiagramBody value={value as unknown as DiagramPresentation} />;
      break;
    case 'schedule-run':
      body = <ScheduleRunBody value={value as unknown as ScheduleRunPresentation} />;
      break;
    case 'apps':
      body = <AppsBody value={value as unknown as AppsPresentation} />;
      break;
    case 'image': {
      const alt = String(value.alt ?? value.title ?? 'Picture');
      const imageValue = value as Record<string, unknown>;
      const cardImage: Record<string, unknown> = { artifactId: value.artifactId, alt };
      for (const field of ['mimeType', 'type', 'name']) {
        if (typeof imageValue[field] === 'string') cardImage[field] = imageValue[field];
      }
      const picture = pictureForPresentationImage(cardImage, ctx, alt);
      body = picture ? (
        <PresentationMedia picture={picture} height={200} onOpenPicture={openPicture} onOpenVideo={openVideo} />
      ) : (
        <InlineValue text={String(value.alt ?? 'Image')} muted />
      );
      break;
    }
    case 'pass':
      body = <InlineValue text={String(value.body ?? '')} />;
      break;
    case 'bug-report':
      body = <InlineValue text={String(value.summary ?? '')} muted />;
      break;
    case 'flights':
      body = (
        <View accessible accessibilityLabel={flightsCardText(value as unknown as FlightsPresentation)}>
          <FlightsBody value={value as unknown as FlightsPresentation} />
        </View>
      );
      break;
    case 'seats':
      body = (
        <View accessible accessibilityLabel={seatsCardText(value as unknown as SeatsPresentation)}>
          <SeatsBody value={value as unknown as SeatsPresentation} />
        </View>
      );
      break;
    default:
      body = <InlineValue text={fallbackCardText(presentation)} muted />;
      break;
  }
  const sources = Array.isArray(value.sources) ? value.sources : [];
  return (
    <View
      style={{
        backgroundColor: colors.surface,
        borderWidth: hairline,
        borderColor: colors.line,
        borderRadius: radii.card,
        padding: spacing.md,
        gap: spacing.sm,
      }}
    >
      <View style={{ gap: 2 }}>
        <Text
          style={{
            ...typeScale.message,
            color: colors.ink,
            fontFamily: fonts.semibold,
            writingDirection: directionStyle(value.title).writingDirection,
            textAlign: directionStyle(value.title).textAlign,
          }}
        >
          {value.title}
        </Text>
        {value.caption ? <InlineValue text={value.caption} muted /> : null}
        {value.asOf ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{value.asOf}</Text> : null}
      </View>
      {body}
      {sources.length ? (
        <View style={{ gap: 4, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.sm, alignItems: 'flex-start' }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted, alignSelf: 'flex-start' }}>Sources</Text>
          {sources.map((source, index) => (
            <Pressable
              key={index}
              accessibilityRole="link"
              accessibilityLabel={`Source: ${source.label}`}
              onPress={() => void openServerLink(source.url)}
              style={{ minHeight: 48, justifyContent: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
            >
              <Text style={{ ...typeScale.secondary, color: colors.accent, flexShrink: 1, textDecorationLine: 'underline', textAlign: 'left', writingDirection: 'ltr' }}>
                {source.label}
              </Text>
              <ExternalLink size={22} color={colors.accent} strokeWidth={1.75} />
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
