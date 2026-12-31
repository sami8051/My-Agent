import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../../components/ui';
import { KeyboardAvoider } from '../../components/Keyboard';
import { RequireSession } from '../../components/TabScreen';
import { alert } from '../../lib/alert';
import { useApp } from '../../state/AppProvider';
import { useTheme } from '../../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../../theme/tokens';
import { isolateBidi } from '../../lib/bidi';
import { renameEngineText } from '../../lib/engine-name';
import { ApiError } from '../../api/client';
import {
  PAYMENT_READ_ERROR,
  PAYMENT_SUBMIT_ERROR,
  PAYMENT_UNAVAILABLE_MESSAGE,
  PAYMENTS_OLDER_SERVER_MESSAGE,
  parsePaymentRequest,
  parsePaymentStatus,
  paymentApprovalCopy,
  paymentCardText,
  paymentDestinationText,
  paymentErrorMessage,
  paymentOriginText,
  paymentStatusLabel,
  paymentStatusMessage,
  validateSecurityCode,
} from '../../lib/payments';
import type { PaymentRequest, PaymentRequestStatus } from '../../api/types';

function isMissingRoute(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status !== 404 && error.status !== 405) return false;
  const clean = error.message.trim();
  return !clean || /^not found/i.test(clean);
}

function PaymentContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const rawId = Array.isArray(params.id) ? params.id[0] : params.id;
  const id = typeof rawId === 'string' ? rawId.trim() : '';

  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<PaymentRequestStatus | null>(null);
  const [request, setRequest] = useState<PaymentRequest | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
      // Never keep the security code after this screen closes.
      setCode('');
    },
    [],
  );

  const load = useCallback(async () => {
    if (!id) {
      setLoading(false);
      setError(PAYMENT_UNAVAILABLE_MESSAGE);
      return;
    }
    setError(null);
    setSubmitError(null);
    try {
      const rawStatus = await api.getPaymentRequestStatus(id);
      const parsedStatus = parsePaymentStatus(rawStatus);
      if (!mounted.current) return;
      if (!parsedStatus) {
        setStatus(null);
        setRequest(null);
        setError(PAYMENT_READ_ERROR);
        return;
      }
      setStatus(parsedStatus);
      setOlder(false);
      if (parsedStatus.status === 'pending') {
        const rawRequest = await api.getPaymentRequest(id);
        const parsedRequest = parsePaymentRequest(rawRequest);
        if (!mounted.current) return;
        if (!parsedRequest) {
          setRequest(null);
          setError(PAYMENT_READ_ERROR);
          return;
        }
        setRequest(parsedRequest);
      } else {
        setRequest(null);
      }
    } catch (caught) {
      if (!mounted.current) return;
      setStatus(null);
      setRequest(null);
      if (isMissingRoute(caught)) {
        setOlder(true);
        setError(null);
      } else {
        setError(paymentErrorMessage(caught, PAYMENT_READ_ERROR));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
  }, [api, id]);

  useEffect(() => {
    void load();
  }, [load]);

  const sendCode = async (value: string) => {
    if (busy) return;
    setBusy(true);
    setSubmitError(null);
    setNote(null);
    try {
      await api.submitPaymentCode(id, value);
      if (!mounted.current) return;
      setNote('My Agent submitted the payment request. Check the shop to see if it accepted the payment.');
      const rawStatus = await api.getPaymentRequestStatus(id).catch(() => null);
      const parsedStatus = parsePaymentStatus(rawStatus);
      if (mounted.current && parsedStatus) {
        setStatus(parsedStatus);
        if (parsedStatus.status !== 'pending') setRequest(null);
      }
    } catch (caught) {
      if (!mounted.current) return;
      setSubmitError(paymentErrorMessage(caught, PAYMENT_SUBMIT_ERROR));
      const rawStatus = await api.getPaymentRequestStatus(id).catch(() => null);
      const parsedStatus = parsePaymentStatus(rawStatus);
      if (mounted.current && parsedStatus) {
        setStatus(parsedStatus);
        if (parsedStatus.status !== 'pending') setRequest(null);
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const confirmApprove = () => {
    if (busy || !request) return;
    setSubmitError(null);
    setNote(null);
    const checked = validateSecurityCode(code);
    if (!checked.ok) {
      setSubmitError(checked.error);
      return;
    }
    const value = checked.value;
    // Clear the masked field at once, before any dialog or network call.
    setCode('');
    const copy = paymentApprovalCopy(request);
    alert(copy.title, copy.message, [
      {
        text: 'Cancel',
        style: 'cancel',
        onPress: () => {
          if (mounted.current) setNote('No code was sent.');
        },
      },
      {
        text: 'Approve & pay',
        style: 'destructive',
        onPress: () => {
          void sendCode(value);
        },
      },
    ]);
  };

  const refuse = () => {
    setCode('');
    setSubmitError(null);
    setNote('No code was sent.');
    goBackSafe();
  };

  const pending = status?.status === 'pending';
  const title = status ? paymentStatusLabel(status.status) : 'Payment request';

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Payment request" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
          {loading ? (
            <Secondary>Loading…</Secondary>
          ) : older ? (
            <View
              accessibilityRole="alert"
              style={{ borderWidth: hairline, borderColor: colors.line, padding: spacing.md }}
            >
              <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                {PAYMENTS_OLDER_SERVER_MESSAGE}
              </Text>
            </View>
          ) : error ? (
            <View style={{ gap: spacing.sm }}>
              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                {renameEngineText(error)}
              </Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Try again"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => {
                    setLoading(true);
                    void load();
                  }}
                />
                <Button label="Close" variant="ghost" fullWidth={false} onPress={goBackSafe} />
              </View>
            </View>
          ) : status && pending && request ? (
            <>
              <View style={{ gap: spacing.sm }}>
                <Heading>{renameEngineText(title)}</Heading>
                <Secondary>{renameEngineText(paymentStatusMessage('pending'))}</Secondary>
              </View>

              <View
                style={{
                  gap: spacing.md,
                  borderWidth: hairline,
                  borderColor: colors.line,
                  borderRadius: radii.card,
                  padding: spacing.md,
                }}
              >
                <View style={{ gap: 2 }}>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Website</Text>
                  <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                    {paymentOriginText(request.origin)}
                  </Text>
                </View>
                <View style={{ gap: 2 }}>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Amount</Text>
                  <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                    {isolateBidi(renameEngineText(request.amount))}
                  </Text>
                </View>
                <View style={{ gap: 2 }}>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Card</Text>
                  <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
                    {paymentCardText(request.card)}
                  </Text>
                </View>
                <View style={{ gap: 2 }}>
                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Where details go</Text>
                  {request.destinations.length === 0 ? (
                    <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                      Only the website above.
                    </Text>
                  ) : (
                    request.destinations.map((destination, index) => (
                      <Text
                        key={`${index}:${destination}`}
                        selectable
                        style={{ ...typeScale.secondary, color: colors.ink }}
                      >
                        {paymentDestinationText(destination)}
                      </Text>
                    ))
                  )}
                </View>
              </View>

              <View style={{ gap: spacing.sm }}>
                <Heading>Card security code</Heading>
                <Secondary>
                  Enter the 3- or 4-digit security code from your card. My Agent sends it once and
                  never shows or keeps it.
                </Secondary>
                <Field
                  label="Card security code"
                  value={code}
                  onChangeText={(value) => setCode(value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="3 or 4 digits"
                  secureTextEntry
                  keyboardType="number-pad"
                  maxLength={4}
                  autoCapitalize="none"
                  autoCorrect={false}
                  error={submitError ?? undefined}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <Button
                    label="Approve & pay"
                    variant="outline"
                    fullWidth={false}
                    loading={busy}
                    disabled={busy || code.length === 0}
                    onPress={confirmApprove}
                    accessibilityHint="Asks for confirmation, then submits the card security code"
                  />
                  <Button
                    label="Refuse / Cancel"
                    variant="ghost"
                    fullWidth={false}
                    disabled={busy}
                    onPress={refuse}
                    accessibilityHint="Leaves this screen without sending any code"
                  />
                </View>
                {submitError ? (
                  <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                    {submitError}
                  </Text>
                ) : null}
                {note ? <Secondary>{note}</Secondary> : null}
              </View>
            </>
          ) : status ? (
            <View style={{ gap: spacing.sm }}>
              <Heading>{renameEngineText(title)}</Heading>
              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                {renameEngineText(paymentStatusMessage(status.status, status.notEntered === true))}
              </Text>
              {note ? <Secondary>{note}</Secondary> : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Check status"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => {
                    setLoading(true);
                    void load();
                  }}
                  accessibilityHint="Reads the payment request status again"
                />
                <Button label="Close" variant="ghost" fullWidth={false} onPress={goBackSafe} />
              </View>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function PaymentScreen() {
  return (
    <RequireSession>
      <PaymentContent />
    </RequireSession>
  );
}
