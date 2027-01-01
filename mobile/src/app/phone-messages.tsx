import React, { useEffect, useState } from 'react';
import { ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Heading,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { RequireSession } from '../components/TabScreen';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, touchTarget, type as typeScale } from '../theme/tokens';
import {
  DEFAULT_PHONE_MESSAGES_PREFS,
  PHONE_MESSAGES_PRIVACY_NOTE,
  SUPPORTED_MESSAGE_APPS,
  isBankOrFinancialMessage,
  isOtpMessage,
  type PhoneMessagesPrefs,
} from '../lib/phone-messages';
import {
  loadBlockedCounters,
  loadPhoneMessagesPrefs,
  savePhoneMessagesPrefs,
  type BlockedCounters,
} from '../lib/phone-messages-storage';

const EMPTY_COUNTERS: BlockedCounters = { blockedOtp: 0, blockedBank: 0 };

function liveCheckResult(sample: string): string | null {
  const text = sample.trim();
  if (!text) return null;
  if (isOtpMessage(text)) return 'Blocked on phone (OTP)';
  if (isBankOrFinancialMessage(text)) return 'Blocked on phone (Bank)';
  return 'Allowed';
}

function PhoneMessagesContent() {
  const { colors } = useTheme();
  const [prefs, setPrefs] = useState<PhoneMessagesPrefs>(DEFAULT_PHONE_MESSAGES_PREFS);
  const [counters, setCounters] = useState<BlockedCounters>(EMPTY_COUNTERS);
  const [sample, setSample] = useState('');

  useEffect(() => {
    let cancelled = false;
    void Promise.all([loadPhoneMessagesPrefs(), loadBlockedCounters()]).then(
      ([savedPrefs, savedCounters]) => {
        if (cancelled) return;
        setPrefs(savedPrefs);
        setCounters(savedCounters);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const persistPrefs = async (next: PhoneMessagesPrefs) => {
    setPrefs(next);
    await savePhoneMessagesPrefs(next);
  };

  const changeEnabled = (value: boolean) => {
    void persistPrefs({ ...prefs, enabled: value });
  };

  const togglePackage = (packageName: string) => {
    if (!prefs.enabled) return;
    const current = Array.isArray(prefs.allowedPackages) ? prefs.allowedPackages : [];
    const allowedPackages = current.includes(packageName)
      ? current.filter((item) => item !== packageName)
      : [...current, packageName];
    void persistPrefs({ ...prefs, allowedPackages });
  };

  const checkResult = liveCheckResult(sample);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Phone messages" onBack={goBackSafe} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
        <View
          style={{
            borderWidth: hairline,
            borderColor: colors.line,
            borderRadius: radii.card,
            backgroundColor: colors.surfaceSage,
            padding: spacing.md,
          }}
        >
          <Text style={{ ...typeScale.secondary, color: colors.ink }}>{PHONE_MESSAGES_PRIVACY_NOTE}</Text>
        </View>

        <View style={{ gap: spacing.sm }}>
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: spacing.md,
              minHeight: touchTarget,
            }}
          >
            <View style={{ flex: 1 }}>
              <Text style={{ ...typeScale.message, color: colors.ink }}>Allow reading chosen apps</Text>
              <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                Off by default. Choose each app below.
              </Text>
            </View>
            <Switch
              accessibilityLabel="Allow reading chosen apps"
              value={prefs.enabled}
              onValueChange={changeEnabled}
              trackColor={{ false: colors.line, true: colors.surfaceSage }}
              thumbColor={prefs.enabled ? colors.accent : colors.inkMuted}
            />
          </View>
        </View>

        <View style={{ gap: spacing.sm }}>
          <Heading>Chosen apps</Heading>
          {SUPPORTED_MESSAGE_APPS.map((app) => {
            const selected = prefs.allowedPackages.includes(app.packageName);
            return (
              <View
                key={app.id}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: spacing.md,
                  minHeight: touchTarget,
                  opacity: prefs.enabled ? 1 : 0.5,
                }}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ ...typeScale.message, color: colors.ink }}>{app.label}</Text>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{app.packageName}</Text>
                </View>
                <Switch
                  accessibilityLabel={app.label}
                  value={selected}
                  disabled={!prefs.enabled}
                  onValueChange={() => togglePackage(app.packageName)}
                  trackColor={{ false: colors.line, true: colors.surfaceSage }}
                  thumbColor={selected ? colors.accent : colors.inkMuted}
                />
              </View>
            );
          })}
        </View>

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
          <Heading>On-phone filter check</Heading>
          <Secondary>
            Verification codes blocked: {counters.blockedOtp} · Bank messages blocked: {counters.blockedBank}
          </Secondary>
          <TextInput
            accessibilityLabel="Sample message to check"
            value={sample}
            onChangeText={setSample}
            placeholder="Type a sample message to check"
            placeholderTextColor={colors.inkMuted}
            multiline
            style={{
              borderWidth: hairline,
              borderColor: colors.line,
              borderRadius: radii.card,
              padding: spacing.sm,
              color: colors.ink,
              minHeight: 64,
            }}
          />
          {checkResult ? (
            <Text accessibilityLiveRegion="polite" style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
              {checkResult}
            </Text>
          ) : (
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
              Checked on this phone. Nothing is sent anywhere.
            </Text>
          )}
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
            This check never sends or saves your sample text.
          </Text>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

export default function PhoneMessagesScreen() {
  return (
    <RequireSession>
      <PhoneMessagesContent />
    </RequireSession>
  );
}
