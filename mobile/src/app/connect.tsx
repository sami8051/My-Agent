import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ScrollView,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Redirect, router } from 'expo-router';
import { CameraView } from 'expo-camera';
import { Eye, EyeOff, QrCode } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ApiError, NOT_REACHABLE_MESSAGE } from '../api/client';
import { readStoredServerAddress } from '../api/session';
import { normalizeServerAddress } from '../lib/address';
import { alert } from '../lib/alert';
import { parseConnectQr } from '../lib/qr';
import { useApp, connectWithAddress, testConnection } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, spacing, type as typeScale } from '../theme/tokens';
import { Button, ErrorState, Field, IconButton, Secondary, Title } from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { Orbit } from '../components/Orbit';

export default function ConnectScreen() {
  const { colors } = useTheme();
  const { sessionReady, signInWithSession, authError, clearAuthError } = useApp();
  const { width } = useWindowDimensions();
  const [address, setAddress] = useState('');
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addressTouched, setAddressTouched] = useState(false);
  const mounted = useRef(true);
  const scanSubscription = useRef<{ remove: () => void } | null>(null);
  const scannedData = useRef<string | null>(null);
  const scannerAvailable = CameraView.isModernBarcodeScannerAvailable;
  const orbitScale = Math.min(0.84, Math.max(0.6, (width / 392) * 0.84));

  useEffect(
    () => () => {
      mounted.current = false;
      scanSubscription.current?.remove();
      scanSubscription.current = null;
    },
    [],
  );

  useEffect(() => {
    void readStoredServerAddress().then((stored) => {
      if (mounted.current && stored) setAddress((current) => current || stored);
    });
  }, []);

  const connectTo = useCallback(
    async (rawAddress: string, rawToken: string) => {
      if (busy) return;
      setError(null);
      clearAuthError();
      const normalized = normalizeServerAddress(rawAddress);
      if (!normalized.ok) {
        setError(normalized.error);
        return;
      }
      const cleanKey = rawToken.trim();
      if (!cleanKey) {
        setError('Enter the access key from My Agent.');
        return;
      }
      setBusy(true);
      try {
        await testConnection(normalized.url, cleanKey);
        await connectWithAddress(normalized.url, cleanKey);
        if (!mounted.current) return;
        signInWithSession(normalized.url);
        router.replace('/');
      } catch (caught) {
        if (!mounted.current) return;
        if (caught instanceof ApiError) {
          if (caught.kind === 'auth') {
            setError(caught.message || 'Wrong access key. Check the access key in My Agent and try again.');
          } else if (caught.kind === 'forbidden') {
            setError(
              `${caught.message || 'This host is not permitted.'} Check that this is the public address set in My Agent.`,
            );
          } else if (caught.kind === 'not_reachable') {
            setError(NOT_REACHABLE_MESSAGE);
          } else {
            setError(caught.message);
          }
        } else {
          setError(NOT_REACHABLE_MESSAGE);
        }
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [busy, clearAuthError, signInWithSession],
  );

  const connect = async () => {
    setAddressTouched(true);
    await connectTo(address, token);
  };

  const handleScanText = useCallback(
    (raw: string) => {
      const parsed = parseConnectQr(raw);
      if (!parsed.ok) {
        setError(parsed.error);
        return;
      }
      setError(null);
      alert(
        'Connect to this PC?',
        `${parsed.address}\n\nMy Agent will use the key in the code to connect to this PC.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Connect', onPress: () => void connectTo(parsed.address, parsed.token) },
        ],
      );
    },
    [connectTo],
  );

  const scan = async () => {
    if (scanning || busy) return;
    setError(null);
    if (!scannerAvailable) {
      setError('The code scanner is not available on this phone. Type the address and key below.');
      return;
    }
    setScanning(true);
    scannedData.current = null;
    scanSubscription.current?.remove();
    scanSubscription.current = CameraView.onModernBarcodeScanned((event) => {
      const data = typeof event?.data === 'string' ? event.data : '';
      scannedData.current = data;
    });
    try {
      await CameraView.launchScanner({ barcodeTypes: ['qr'] });
      // On Android the promise resolves after a code is read; the event carries the text.
      // Wait briefly in case the event is delivered after the promise resolves.
      for (let attempt = 0; attempt < 10 && (scannedData.current === null || scannedData.current === ''); attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const data = scannedData.current;
      if (data !== null && data !== '') handleScanText(data);
      else if (mounted.current) {
        setError('The code could not be read. Try again, or type the address and key below.');
      }
    } catch (caught) {
      if (!mounted.current) return;
      const message = caught instanceof Error ? caught.message : '';
      if (!/cancel/i.test(message)) {
        setError('The scanner did not open. Type the address and key below.');
      }
    } finally {
      scanSubscription.current?.remove();
      scanSubscription.current = null;
      if (mounted.current) setScanning(false);
    }
  };

  if (sessionReady) return <Redirect href="/" />;

  const shownError = error ?? authError;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }}>
      <KeyboardAvoider>
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: spacing.lg,
            paddingTop: spacing.md,
            paddingBottom: spacing.xl,
            gap: spacing.lg,
          }}
          keyboardShouldPersistTaps="handled"
        >
          <Orbit scale={orbitScale} apps={[]} label="My Agent" character />

          <View style={{ gap: spacing.sm }}>
            <Title>Your agent, on your own PC</Title>
            <Secondary style={{ ...typeScale.message, color: colors.inkMuted }}>
              On your PC, open My Agent, go to Phones and tap Add phone.
            </Secondary>
            <Secondary style={{ ...typeScale.secondary, color: colors.inkMuted }}>
              Scan the code on your PC, or type the server address and the access key. You only need to do this once.
            </Secondary>
          </View>

          {shownError ? <ErrorState message={shownError} /> : null}

          <View style={{ gap: spacing.sm }}>
            <Button
              label="Scan the code on your PC"
              onPress={() => void scan()}
              loading={scanning}
              disabled={busy}
              icon={<QrCode size={22} color={colors.onPrimary} strokeWidth={1.75} />}
              accessibilityHint="Opens the camera to scan the connection code shown on your PC"
            />
            {!scannerAvailable ? (
              <Secondary>
                The code scanner is not available on this phone. Type the address and key below.
              </Secondary>
            ) : null}
          </View>

          <View
            style={{
              borderTopWidth: hairline,
              borderColor: colors.line,
              paddingTop: spacing.lg,
            }}
          >
            <Text style={{ ...typeScale.secondaryMedium, color: colors.ink, fontFamily: fonts.semibold }}>
              Or type the address and key
            </Text>
          </View>

          <View style={{ gap: spacing.lg }}>
            <Field
              label="Server address"
              value={address}
              onChangeText={(value) => {
                setAddress(value);
                setAddressTouched(true);
                if (error) setError(null);
              }}
              placeholder="https://my-pc.example.com"
              keyboardType="url"
              autoComplete="url"
              textContentType="URL"
              accessibilityLabel="Server address"
              error={
                addressTouched && address.length > 0 && !normalizeServerAddress(address).ok
                  ? (normalizeServerAddress(address) as { ok: false; error: string }).error
                  : undefined
              }
              returnKeyType="next"
            />
            <Field
              label="Access key"
              value={token}
              onChangeText={(value) => {
                setToken(value);
                if (error) setError(null);
              }}
              placeholder="Paste the access key from My Agent"
              secureTextEntry={!showToken}
              autoComplete="off"
              textContentType="password"
              accessibilityLabel="Access key"
              returnKeyType="done"
              onSubmitEditing={() => void connect()}
              right={
                <IconButton
                  label={showToken ? 'Hide access key' : 'Show access key'}
                  onPress={() => setShowToken((shown) => !shown)}
                  icon={
                    showToken ? (
                      <EyeOff size={22} color={colors.inkMuted} strokeWidth={1.75} />
                    ) : (
                      <Eye size={22} color={colors.inkMuted} strokeWidth={1.75} />
                    )
                  }
                />
              }
            />
            <Button label="Connect" onPress={() => void connect()} loading={busy} />
          </View>
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}
