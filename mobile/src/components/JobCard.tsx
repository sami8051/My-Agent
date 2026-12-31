import React, { useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { EllipsisVertical, Copy, Sparkles } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { MyAppsError } from '../api/client';
import { alert } from '../lib/alert';
import { toast } from '../lib/toast';
import { truncate } from '../lib/format';
import { ChatMedia, ChatMediaGrid, MakingPicture } from './ChatMedia';
import { FloatingMenu } from './FloatingMenu';
import { IconButton, Sheet } from './ui';
import { MediaModelChooserSheet, useMediaModels } from './MediaModels';
import { Ring } from './Ring';
import { connectOpenRouterNow } from '../lib/openrouter-connect';
import { mediaRatio } from '../lib/image-viewer';
import { registerPictureRow } from '../lib/picture-row';
import { registerVideoRow } from '../lib/video-row';
import { videoFromMediaFile } from '../lib/video';
import { pictureFromArtifact } from '../lib/picture';
import {
  artifactForMediaFile,
  confirmBody,
  confirmLabel,
  elapsedText,
  jobCostText,
  jobNeedsFileRetry,
  jobStatusLine,
  mediaMetaForJob,
  priceLine,
  type JobCardPlan,
} from '../lib/make';
import type { PictureDescriptor } from '../lib/picture';
import { OLDER_SERVER_MESSAGE } from '../lib/older-server';
import { directionStyle, isPersianText } from '../lib/direction';

function mentionsKey(text: string | null | undefined): boolean {
  return /openrouter|openrouter key|no key|key is not set|add.*key/i.test(text ?? '');
}

/** A made picture or video job in the main chat (TASK-15 C2). */
export function JobCard({ plan }: { plan: JobCardPlan }) {
  const { job, files } = plan;
  const { colors } = useTheme();
  const { api, serverUrl, refreshMediaJobs, fillComposer, openChat } = useApp();
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState<'confirm' | 'stop' | 'no' | 'retry' | 'connect' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [promptOpen, setPromptOpen] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const media = useMediaModels();
  const knownRatio = useMemo(() => {
    const shape = job.choices?.aspectRatio ?? job.choices?.aspect_ratio ?? job.choices?.shape;
    return mediaRatio(shape);
  }, [job.choices]);
  const [confirmPrice, setConfirmPrice] = useState<{ known: boolean; estimateUsd: number | null }>(() => ({
    known: job.estimateKnown,
    estimateUsd: job.estimateUsd,
  }));

  const active = job.status === 'running' || job.status === 'queued';
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);

  // A refreshed job can bring a new estimate; confirm the current price, not a stale one.
  useEffect(() => {
    setConfirmPrice({ known: job.estimateKnown, estimateUsd: job.estimateUsd });
  }, [job.id, job.estimateKnown, job.estimateUsd]);

  // Models are only needed for a friendly model name.
  const [modelNames, setModelNames] = useState<Record<string, string>>({});
  useEffect(() => {
    if (modelNames[job.model]) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const answer = await api.getMediaModels(job.kind);
        if (cancelled) return;
        const map: Record<string, string> = {};
        for (const model of answer.models ?? []) map[model.id] = model.name;
        setModelNames((current) => ({ ...current, ...map }));
      } catch {
        // The model id is shown as it is.
      }
    })();
    return () => {
      cancelled = true;
    };
    // Fetch again only when the chat kind or model changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, job.kind, job.model]);

  const context = useMemo(() => ({ baseUrl: serverUrl, origin: 'Chat', botId: null }), [serverUrl]);

  const confirmYes = async () => {
    if (busy) return;
    setBusy('confirm');
    setError(null);
    try {
      await api.confirmMediaJob(job.id, confirmBody(confirmPrice));
      await refreshMediaJobs();
    } catch (caught) {
      if (caught instanceof MyAppsError && caught.kind === 'conflict') {
        setError(caught.message);
        try {
          const updated = await api.getMediaJob(job.id);
          setConfirmPrice({ known: updated.estimateKnown, estimateUsd: updated.estimateUsd });
        } catch {
          // Keep the shown price.
        }
        void refreshMediaJobs();
      } else if (caught instanceof MyAppsError && (caught.kind === 'not_set_up' || caught.status === 404)) {
        setError(OLDER_SERVER_MESSAGE);
      } else {
        setError(caught instanceof Error ? caught.message : 'Could not confirm. Try again.');
      }
    } finally {
      setBusy(null);
    }
  };

  const stopJob = async () => {
    if (busy) return;
    setBusy('stop');
    setError(null);
    try {
      await api.stopMediaJob(job.id);
      await refreshMediaJobs();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not stop. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const sayNo = () => {
    if (busy) return;
    alert('Say no to this job?', 'It will not be made, and it will cost nothing.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'No',
        style: 'destructive',
        onPress: () => {
          setBusy('no');
          setError(null);
          void api
            .stopMediaJob(job.id)
            .then(() => refreshMediaJobs())
            .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : 'Could not stop. Try again.'))
            .finally(() => setBusy(null));
        },
      },
    ]);
  };

  const fileRetry = jobNeedsFileRetry(job);
  // The job waits for the connection and starts by itself after it: no price question before.
  const waitsForConnection = job.status === 'waiting' && job.waitReason === 'connect';
  const keyBlocked = waitsForConnection || mentionsKey(job.failure) || mentionsKey(job.note) || mentionsKey(error);

  const connectAndContinue = async () => {
    if (busy) return;
    setBusy('connect');
    setError(null);
    try {
      const connected = await connectOpenRouterNow(api);
      if (!connected) {
        setBusy(null);
        setError('OpenRouter is not connected. Try again.');
        return;
      }
      await refreshMediaJobs();
      if (job.status === 'failed' && keyBlocked) {
        // The same request goes on by itself: no retyping.
        await api.retryMediaJob(job.id);
        await refreshMediaJobs();
      }
      await media.reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not connect OpenRouter. Try again.');
    } finally {
      setBusy(null);
    }
  };

  const tryAgain = async () => {
    if (busy) return;
    if (fileRetry) {
      setBusy('retry');
      setError(null);
      try {
        await api.retryMediaJob(job.id);
        await refreshMediaJobs();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : 'Could not load the video again. Try again.');
      } finally {
        setBusy(null);
      }
      return;
    }
    await openChat(null);
    fillComposer(`Make this again: ${job.prompt}`);
    router.navigate('/');
  };

  const openPicture = (tapped: PictureDescriptor, all: PictureDescriptor[]) => {
    if (!all.some((entry) => entry.id === tapped.id)) all.push(tapped);
    const row = registerPictureRow({ pictures: all, source: 'composer' });
    router.push({ pathname: '/image', params: { row: row.id, id: tapped.id } });
  };

  const openVideo = (videoId: string) => {
    const videos = files
      .filter((file) => file.kind === 'video')
      .map((file) => videoFromMediaFile(file, mediaMetaForJob(job, file.id), context));
    const tapped = videos.find((video) => video.id === videoId);
    if (!tapped) return;
    const row = registerVideoRow({ videos, source: 'job' });
    router.push({ pathname: '/video', params: { row: row.id, id: tapped.id } });
  };

  const pictures: PictureDescriptor[] = useMemo(
    () =>
      files
        .filter((file) => file.kind === 'picture')
        .map((file): PictureDescriptor | null => {
          const base = pictureFromArtifact(artifactForMediaFile(file), {
            baseUrl: serverUrl,
            origin: 'Chat',
            botId: null,
            createdAt: file.createdAt ?? job.createdAt,
          });
          if (!base) return null;
          return { ...base, name: file.name || base.name, media: mediaMetaForJob(job, file.id), createdAt: file.createdAt ?? job.createdAt };
        })
        .filter((entry): entry is PictureDescriptor => entry !== null),
    [files, job, serverUrl],
  );

  const videoFiles = files.filter((file) => file.kind === 'video');
  const promptDir = directionStyle(job.prompt);

  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingVertical: 6 }}>
      <View
        style={{
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.md,
          gap: spacing.sm,
        }}
      >
        {job.status !== 'done' ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted, flex: 1 }} numberOfLines={1}>
                {job.kind === 'video' ? 'Video' : 'Picture'} · {modelNames[job.model] || job.model}
              </Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{jobStatusLine(job)}</Text>
              <IconButton
                label="Picture actions"
                onPress={() => setMenuOpen(true)}
                icon={<EllipsisVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            </View>
            <Text
              style={{
                ...typeScale.message,
                color: colors.ink,
                fontFamily: isPersianText(job.prompt) ? fonts.persian : fonts.medium,
                writingDirection: promptDir.writingDirection,
                textAlign: promptDir.textAlign,
              }}
            >
              {truncate(job.prompt, 220)}
            </Text>
          </>
        ) : null}

        {job.status === 'waiting' ? (
          <View style={{ gap: spacing.sm }}>
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{priceLine(confirmPrice)}</Text>
            {error ? <Text style={{ ...typeScale.caption, color: colors.error }}>{error}</Text> : null}
            {keyBlocked ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Connect OpenRouter"
                disabled={busy !== null}
                onPress={() => void connectAndContinue()}
                style={{ minHeight: 48, alignSelf: 'flex-start', paddingHorizontal: spacing.lg, borderRadius: radii.card, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary, fontFamily: fonts.semibold }}>{busy === 'connect' ? 'Connecting…' : 'Connect OpenRouter'}</Text>
              </Pressable>
            ) : null}
            <View style={{ flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' }}>
              {waitsForConnection ? null : <Pressable
                accessibilityRole="button"
                accessibilityLabel={confirmLabel(confirmPrice)}
                disabled={busy !== null}
                onPress={() => void confirmYes()}
                style={{ minHeight: 48, paddingHorizontal: spacing.lg, borderRadius: radii.card, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary, fontFamily: fonts.semibold }}>{confirmLabel(confirmPrice)}</Text>
              </Pressable>}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="No"
                disabled={busy !== null}
                onPress={sayNo}
                style={{ minHeight: 48, paddingHorizontal: spacing.lg, borderRadius: radii.card, borderWidth: hairline, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>No</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {job.status === 'running' || job.status === 'queued' ? (
          <View style={{ gap: spacing.sm }}>
            {job.kind === 'picture' ? (
              <MakingPicture knownRatio={knownRatio} createdAt={job.createdAt} now={now} />
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
              {job.kind === 'picture' ? null : <Ring state="working" size={18} decorative />}
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{elapsedText(job.createdAt, now)}</Text>
              {typeof job.progress === 'number' && job.progress > 0 ? (
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{Math.round(job.progress * 100)}%</Text>
              ) : null}
            </View>
            {job.canStop ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Stop"
                disabled={busy !== null}
                onPress={() => void stopJob()}
                style={{ minHeight: 48, alignSelf: 'flex-start', paddingHorizontal: spacing.lg, borderRadius: radii.card, borderWidth: hairline, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{busy === 'stop' ? 'Stopping…' : 'Stop'}</Text>
              </Pressable>
            ) : job.kind === 'video' ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>You can close the app, it goes on on your PC.</Text>
            ) : null}
            {error ? <Text style={{ ...typeScale.caption, color: colors.error }}>{error}</Text> : null}
          </View>
        ) : null}

        {job.status === 'failed' || job.status === 'stopped' ? (
          <View style={{ gap: spacing.sm }}>
            <Text style={{ ...typeScale.secondary, color: colors.ink }}>{job.failure || (job.status === 'stopped' ? 'It was stopped.' : 'It did not finish.')}</Text>
            {jobCostText(job) ? <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{jobCostText(job)}</Text> : null}
            {error ? <Text style={{ ...typeScale.caption, color: colors.error }}>{error}</Text> : null}
            {keyBlocked ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Connect OpenRouter"
                disabled={busy !== null}
                onPress={() => void connectAndContinue()}
                style={{ minHeight: 48, alignSelf: 'flex-start', paddingHorizontal: spacing.lg, borderRadius: radii.card, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
              >
                <Text style={{ ...typeScale.secondaryMedium, color: colors.onPrimary, fontFamily: fonts.semibold }}>{busy === 'connect' ? 'Connecting…' : 'Connect OpenRouter'}</Text>
              </Pressable>
            ) : null}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Try again"
              accessibilityState={{ disabled: busy !== null }}
              disabled={busy !== null}
              onPress={() => void tryAgain()}
              style={{ minHeight: 48, alignSelf: 'flex-start', paddingHorizontal: spacing.lg, borderRadius: radii.card, borderWidth: hairline, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', opacity: busy ? 0.6 : 1 }}
            >
              <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{busy === 'retry' ? 'Trying again…' : 'Try again'}</Text>
            </Pressable>
          </View>
        ) : null}

        {job.status === 'done' ? (
          <View style={{ gap: spacing.sm }}>
            {pictures.length > 1 ? (
              <ChatMediaGrid pictures={pictures} knownRatioFor={() => knownRatio} onPress={(picture) => openPicture(picture, pictures)} />
            ) : null}
            {pictures.length === 1 ? (
              <ChatMedia
                item={{ kind: 'picture', picture: pictures[0]! }}
                knownRatio={knownRatio}
                fadeIn
                onPress={() => openPicture(pictures[0]!, pictures)}
              />
            ) : null}
            {videoFiles.map((file) => {
              const video = videoFromMediaFile(file, mediaMetaForJob(job, file.id), context);
              return (
                <ChatMedia
                  key={file.id}
                  item={{ kind: 'video', video }}
                  knownRatio={knownRatio}
                  fadeIn
                  onPress={() => openVideo(video.id)}
                />
              );
            })}
            {pictures.length === 0 && videoFiles.length === 0 ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>No file came back.</Text>
            ) : null}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.xs }}>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted, flex: 1 }} numberOfLines={1}>
                {[modelNames[job.model] || job.model, jobCostText(job)].filter(Boolean).join(' · ')}
              </Text>
              <IconButton
                label="Picture actions"
                onPress={() => setMenuOpen(true)}
                icon={<EllipsisVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
              />
            </View>
          </View>
        ) : null}

        {job.status === 'unknown' ? (
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Not sure it finished. It will show here when it does.</Text>
        ) : null}
      </View>

      <FloatingMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        title="Picture and video actions"
        items={[
          {
            key: 'change-model',
            label: 'Change model',
            Icon: Sparkles,
            onPress: () => setModelOpen(true),
          },
          {
            key: 'prompt',
            label: 'Prompt',
            Icon: Copy,
            onPress: () => setPromptOpen(true),
          },
        ]}
      />

      <Sheet visible={promptOpen} onClose={() => setPromptOpen(false)} title="Prompt">
        <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.lg, gap: spacing.md }}>
          <ScrollView style={{ maxHeight: 460 }}>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {job.prompt}
            </Text>
          </ScrollView>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Copy prompt"
            onPress={() => {
              void Clipboard.setStringAsync(job.prompt).then(() => toast('Prompt copied.'));
            }}
            style={{ minHeight: 48, alignSelf: 'flex-start', paddingHorizontal: spacing.lg, borderRadius: radii.card, borderWidth: hairline, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Copy</Text>
          </Pressable>
        </View>
      </Sheet>

      <MediaModelChooserSheet
        visible={modelOpen}
        kind={job.kind}
        state={media}
        onClose={() => setModelOpen(false)}
      />
    </View>
  );
}

