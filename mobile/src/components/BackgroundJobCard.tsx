import React, { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { router } from 'expo-router';
import { EllipsisVertical, ExternalLink, Square } from 'lucide-react-native';

import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { useApp } from '../state/AppProvider';
import { IconButton } from './ui';
import { FloatingMenu } from './FloatingMenu';
import { elapsedText } from '../lib/make';
import { formatRelative } from '../lib/format';
import type { Task } from '../api/types';

/**
 * One quiet card for a background job in its chat (TASK-19U 15): title,
 * current step, time and a menu with "Open task" and "Stop task". When the
 * job is done the same card shows the result.
 */
export function BackgroundJobCard({ task }: { task: Task }) {
  const { colors } = useTheme();
  const { api, refreshNow } = useApp();
  const [now, setNow] = useState(() => Date.now());
  const [menuOpen, setMenuOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const working = task.status === 'working' || task.status === 'queued' || task.status === 'waiting' || task.status === 'scheduled';

  useEffect(() => {
    if (!working) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working]);

  const done = task.status === 'done';
  const stopped = task.status === 'cancelled';
  const failed = task.status === 'failed';
  const title = task.title || 'Background task';
  const step = done
    ? task.result || 'Done.'
    : stopped
      ? task.cancelReason === 'owner_stopped'
        ? 'Stopped by you.'
        : task.result || 'Stopped.'
      : failed
        ? task.result || 'Did not finish.'
        : task.now || (working ? 'Working' : task.status);
  const timeText = working
    ? elapsedText(task.createdAt, now)
    : task.closedAt
      ? formatRelative(task.closedAt)
      : formatRelative(task.updatedAt || task.createdAt);

  const stopTask = async () => {
    if (stopping || !working) return;
    setStopping(true);
    setError(null);
    try {
      await api.stopTask(task.id);
      await refreshNow();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not stop the task. Try again.');
    } finally {
      setStopping(false);
    }
  };

  const openTask = () => {
    router.push({ pathname: '/goal/[id]', params: { id: task.id, kind: 'task' } });
  };

  return (
    <View style={{ paddingHorizontal: spacing.lg, paddingVertical: 6 }}>
      <View
        style={{
          borderWidth: hairline,
          borderColor: colors.line,
          borderRadius: radii.card,
          backgroundColor: colors.surface,
          padding: spacing.md,
          gap: spacing.xs,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${title}. Background task. ${step}. Open task.`}
            onPress={openTask}
            style={({ pressed }) => ({ flex: 1, gap: 2, opacity: pressed ? 0.7 : 1 })}
          >
            <Text numberOfLines={2} style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
              {title}
            </Text>
            <Text numberOfLines={2} style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              {step}
            </Text>
          </Pressable>
          <IconButton
            label="Task actions"
            onPress={() => setMenuOpen(true)}
            icon={<EllipsisVertical size={20} color={colors.inkMuted} strokeWidth={1.75} />}
          />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{timeText}</Text>
          {done ? <Text style={{ ...typeScale.caption, color: colors.accent }}>Done</Text> : null}
          {stopped || failed ? (
            <Text style={{ ...typeScale.caption, color: colors.error }}>{stopped ? 'Stopped' : 'Failed'}</Text>
          ) : null}
        </View>
        {error ? <Text style={{ ...typeScale.caption, color: colors.error }}>{error}</Text> : null}
      </View>

      <FloatingMenu
        visible={menuOpen}
        onClose={() => setMenuOpen(false)}
        title="Task actions"
        items={[
          { key: 'open', label: 'Open task', Icon: ExternalLink, onPress: openTask },
          {
            key: 'stop',
            label: stopping ? 'Stopping…' : 'Stop task',
            Icon: Square,
            disabled: !working || stopping,
            destructive: true,
            onPress: () => void stopTask(),
          },
        ]}
      />
    </View>
  );
}
