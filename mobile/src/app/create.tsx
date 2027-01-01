import React, { useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  ChoiceChip,
  Field,
  Heading,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import {
  CREATE_KINDS,
  CREATE_MAX_PROMPT,
  planCreateRequest,
  type CreateKind,
} from '../lib/create-studio';

function CreateContent() {
  const { colors } = useTheme();
  const { fillComposer, openChat } = useApp();
  const [kind, setKind] = useState<CreateKind>('document');
  const [prompt, setPrompt] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const plan = useMemo(
    () => planCreateRequest({ kind, prompt, confirmed }),
    [kind, prompt, confirmed],
  );

  const chooseKind = (next: CreateKind) => {
    setKind(next);
    setConfirmed(false);
    setNote(null);
  };

  const openInChat = async () => {
    if (!plan.ok || !plan.canProceed || busy) {
      setNote(plan.ok ? 'Confirm the cost first.' : plan.error);
      return;
    }
    setBusy(true);
    setNote(null);
    try {
      await openChat(null);
      fillComposer(plan.handoffPrompt);
      router.navigate('/');
    } catch (caught) {
      setNote(caught instanceof Error && caught.message ? caught.message : 'Could not open the chat. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const onMainPress = () => {
    if (!plan.ok) {
      setNote(plan.error);
      return;
    }
    if (plan.needsCostConfirm && !confirmed) {
      setConfirmed(true);
      setNote(null);
      return;
    }
    void openInChat();
  };

  const priceLine = plan.ok ? plan.priceText : '';
  const mainLabel = !plan.ok
    ? 'Open in chat'
    : plan.needsCostConfirm && !confirmed
      ? `Confirm ${plan.priceText}`
      : 'Open in chat';

  return (
    <SafeAreaView
      style={{ flex: 1, backgroundColor: colors.background }}
      edges={['top', 'left', 'right', 'bottom']}
    >
      <ScreenHeader title="Create" onBack={goBackSafe} />
      <KeyboardAvoider>
        <ScrollView
          contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}
        >
          <View style={{ gap: spacing.sm }}>
            <Heading>What do you want to make?</Heading>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
              {CREATE_KINDS.map((entry) => (
                <ChoiceChip
                  key={entry.kind}
                  label={entry.label}
                  selected={kind === entry.kind}
                  onPress={() => chooseKind(entry.kind)}
                />
              ))}
            </View>
            <Secondary>{CREATE_KINDS.find((entry) => entry.kind === kind)?.description ?? ''}</Secondary>
          </View>

          <Field
            label="Description"
            value={prompt}
            onChangeText={(value) => {
              setPrompt(value);
              setConfirmed(false);
              setNote(null);
            }}
            placeholder="Describe what you want, in one or two sentences."
            multiline
            maxLength={CREATE_MAX_PROMPT}
            textStyle={{ minHeight: 110 }}
          />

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
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Price</Text>
            <Text style={{ ...typeScale.message, color: colors.ink }}>{priceLine || '—'}</Text>
            {plan.ok && plan.needsCostConfirm && confirmed ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Cost confirmed. Open the chat to continue; nothing is sent until you send it.
              </Text>
            ) : null}
            {plan.ok && plan.needsCostConfirm && !confirmed ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                This is above your confirmation limit. Confirm the cost first.
              </Text>
            ) : null}
            {plan.ok ? (
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                {plan.handoffPrompt}
              </Text>
            ) : null}
          </View>

          {note ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
              {note}
            </Text>
          ) : null}

          <View style={{ gap: spacing.xs }}>
            <Button
              label={mainLabel}
              loading={busy}
              disabled={busy}
              onPress={onMainPress}
              accessibilityHint="Puts the request in the chat box. It does not send it."
            />
            <Secondary>Nothing is sent until you tap Send in the chat.</Secondary>
          </View>
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function CreateScreen() {
  return (
    <RequireSession>
      <CreateContent />
    </RequireSession>
  );
}
