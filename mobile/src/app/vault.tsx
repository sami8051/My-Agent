import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  Image,
  NativeModules,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import { Lock } from 'lucide-react-native';

import {
  Button,
  ChoiceChip,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  SearchField,
  Secondary,
  Sheet,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { vaultEntryIconUrl } from '../api/client';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { alert } from '../lib/alert';
import { directionStyle } from '../lib/direction';
import { isolateBidi } from '../lib/bidi';
import {
  CLIPBOARD_CLEAR_MS,
  VAULT_COPIED_NOTICE,
  VAULT_OLDER_SERVER_MESSAGE,
  VAULT_PRIVACY_NOTE,
  authenticateVault,
  createVaultClipboardGuard,
  filterVaultEntries,
  formatCardNumber,
  formatVaultActivityRow,
  isVaultOlderServer,
  isVaultSessionCurrent,
  maskCardNumber,
  parseVaultActivity,
  parseVaultCsvLogins,
  parseVaultEntries,
  summarizeVaultImport,
  validateCardDraft,
  validateLoginDraft,
  vaultAuthNotice,
  vaultErrorMessage,
  vaultOriginHost,
} from '../lib/vault';
import type {
  VaultActivity,
  VaultCardDetails,
  VaultCardInput,
  VaultCardUpdate,
  VaultEntryDetails,
  VaultListEntry,
  VaultLoginDetails,
  VaultLoginInput,
  VaultLoginUpdate,
} from '../api/types';

type Segment = 'logins' | 'cards' | 'activity';

type FormMode =
  | { kind: 'none' }
  | { kind: 'add-login' }
  | { kind: 'add-card' }
  | { kind: 'edit-login'; id: string }
  | { kind: 'edit-card'; id: string }
  | { kind: 'import' };

interface LoginForm {
  label: string;
  origin: string;
  username: string;
  password: string;
  authenticatorKey: string;
}

interface CardForm {
  label: string;
  cardholder: string;
  cardNumber: string;
  expiryMonth: string;
  expiryYear: string;
}

const EMPTY_LOGIN_FORM: LoginForm = {
  label: '',
  origin: '',
  username: '',
  password: '',
  authenticatorKey: '',
};

const EMPTY_CARD_FORM: CardForm = {
  label: '',
  cardholder: '',
  cardNumber: '',
  expiryMonth: '',
  expiryYear: '',
};

/** Set FLAG_SECURE while the vault is on screen, so no screenshot or preview can show it. */
function setSecureFlag(secure: boolean): void {
  try {
    const module = NativeModules.BrowserSecure as { setSecure?: (value: boolean) => void } | undefined;
    module?.setSecure?.(secure);
  } catch {
    // Best effort: the vault still works if the module is absent.
  }
}

function initialFor(text: string): string {
  const clean = String(text ?? '').trim();
  return clean ? clean[0]!.toUpperCase() : '?';
}

function VaultContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow, makeImageSource } = useApp();
  const mounted = useRef(true);
  const authBusyRef = useRef(false);
  const unlockedRef = useRef(false);
  const lockGenRef = useRef(0);
  const editSnapshot = useRef<VaultEntryDetails | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const canWriteSecrets = useCallback(
    (token: number) =>
      isVaultSessionCurrent({
        mounted: mounted.current,
        unlocked: unlockedRef.current,
        requestGeneration: token,
        currentGeneration: lockGenRef.current,
      }),
    [],
  );

  const guard = useMemo(
    () =>
      createVaultClipboardGuard({
        setString: async (value) => {
          await Clipboard.setStringAsync(value);
        },
        getString: () => Clipboard.getStringAsync(),
      }),
    [],
  );

  // The vault starts LOCKED every time this screen opens.
  const [locked, setLocked] = useState(true);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [entries, setEntries] = useState<VaultListEntry[] | null>(null);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [listOlder, setListOlder] = useState(false);

  const [segment, setSegment] = useState<Segment>('logins');
  const [query, setQuery] = useState('');
  const [failedIcons, setFailedIcons] = useState<Record<string, boolean>>({});

  const [selected, setSelected] = useState<VaultListEntry | null>(null);
  const [details, setDetails] = useState<VaultEntryDetails | null>(null);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [revealedPassword, setRevealedPassword] = useState<string | null>(null);
  const [shownPassword, setShownPassword] = useState(false);
  const [revealedCard, setRevealedCard] = useState<string | null>(null);
  const [shownCard, setShownCard] = useState(false);

  const [form, setForm] = useState<FormMode>({ kind: 'none' });
  const [loginForm, setLoginForm] = useState<LoginForm>(EMPTY_LOGIN_FORM);
  const [cardForm, setCardForm] = useState<CardForm>(EMPTY_CARD_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [formBusy, setFormBusy] = useState(false);
  const [importText, setImportText] = useState('');
  const [importError, setImportError] = useState<string | null>(null);

  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const [activity, setActivity] = useState<VaultActivity | null>(null);
  const [activityLoading, setActivityLoading] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [activityOlder, setActivityOlder] = useState(false);
  const [activityMore, setActivityMore] = useState(false);

  const clearNoticeTimer = () => {
    if (noticeTimer.current !== null) {
      clearTimeout(noticeTimer.current);
      noticeTimer.current = null;
    }
  };

  /** Wipes every decrypted value and transient flag from the screen state. */
  const wipeSecrets = useCallback(() => {
    setEntries(null);
    setSelected(null);
    setDetails(null);
    setDetailsError(null);
    setDetailsLoading(false);
    setRevealedPassword(null);
    setShownPassword(false);
    setRevealedCard(null);
    setShownCard(false);
    setQuery('');
    setForm({ kind: 'none' });
    setLoginForm(EMPTY_LOGIN_FORM);
    setCardForm(EMPTY_CARD_FORM);
    setFormError(null);
    setFormBusy(false);
    setImportText('');
    setImportError(null);
    setActivity(null);
    setActivityError(null);
    setActivityLoading(false);
    setActivityOlder(false);
    setActivityMore(false);
    setError(null);
    setListError(null);
    setListLoading(false);
    setListOlder(false);
    setBusyAction(null);
    setFailedIcons({});
    setAuthBusy(false);
    setCopyNotice(null);
    editSnapshot.current = null;
    authBusyRef.current = false;
    clearNoticeTimer();
  }, []);

  const lockNow = useCallback(
    (cancelUnlock = true) => {
      if (cancelUnlock) lockGenRef.current += 1;
      unlockedRef.current = false;
      setLocked(true);
      setNote(null);
      setAuthError(null);
      wipeSecrets();
      void guard.lock();
    },
    [guard, wipeSecrets],
  );

  const attemptUnlock = useCallback(async () => {
    if (authBusyRef.current) return;
    authBusyRef.current = true;
    setAuthBusy(true);
    setAuthError(null);
    const token = lockGenRef.current;
    try {
      const result = await authenticateVault();
      if (!mounted.current || token !== lockGenRef.current) return;
      if (result.ok) {
        if (AppState.currentState !== 'active') return;
        unlockedRef.current = true;
        setLocked(false);
        setAuthError(null);
      } else {
        setLocked(true);
        setAuthError(vaultAuthNotice(result));
      }
    } finally {
      authBusyRef.current = false;
      if (mounted.current) setAuthBusy(false);
    }
  }, []);

  // No screenshots while this screen is mounted; copied values leave on unmount.
  useEffect(() => {
    setSecureFlag(true);
    return () => {
      setSecureFlag(false);
      void guard.lock();
    };
  }, [guard]);

  // Unlock prompt opens right away when the screen opens.
  useEffect(() => {
    void attemptUnlock();
  }, [attemptUnlock]);

  // Re-lock whenever the app leaves the front.
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') lockNow(!authBusyRef.current);
    });
    return () => subscription.remove();
  }, [lockNow]);

  useEffect(
    () => () => {
      mounted.current = false;
      unlockedRef.current = false;
      lockGenRef.current += 1;
      clearNoticeTimer();
    },
    [],
  );

  const loadVault = useCallback(async () => {
    const token = lockGenRef.current;
    setListLoading(true);
    setListError(null);
    try {
      const parsed = parseVaultEntries(await api.getVault());
      if (!canWriteSecrets(token)) return;
      if (!parsed) {
        setEntries(null);
        setListError('The server sent a vault answer the app could not read.');
        setListOlder(false);
        return;
      }
      setEntries(parsed);
      setListOlder(false);
    } catch (caught) {
      if (!canWriteSecrets(token)) return;
      setEntries(null);
      if (isVaultOlderServer(caught)) {
        setListOlder(true);
        setListError(null);
      } else {
        setListError(vaultErrorMessage(caught, 'Could not load saved logins and cards from your PC.'));
      }
    } finally {
      if (mounted.current && token === lockGenRef.current) setListLoading(false);
    }
  }, [api, canWriteSecrets]);

  useEffect(() => {
    if (!locked) void loadVault();
  }, [locked, loadVault]);

  const loadActivity = useCallback(
    async (more?: { at: string; id: string }) => {
      const token = lockGenRef.current;
      if (more) setActivityMore(true);
      else setActivityLoading(true);
      setActivityError(null);
      try {
        const raw = await api.getVaultActivity(more ?? {});
        const parsed = parseVaultActivity(raw);
        if (!canWriteSecrets(token)) return;
        if (!parsed) {
          setActivityError('The server sent an activity answer the app could not read.');
          return;
        }
        setActivityOlder(false);
        setActivity((current) => {
          if (!more || !current) return parsed;
          return { week: parsed.week, entries: [...current.entries, ...parsed.entries], ...(parsed.next ? { next: parsed.next } : {}) };
        });
      } catch (caught) {
        if (!canWriteSecrets(token)) return;
        if (isVaultOlderServer(caught)) {
          setActivityOlder(true);
          setActivity(null);
        } else {
          setActivityError(vaultErrorMessage(caught, 'Could not load vault activity from your PC.'));
        }
      } finally {
        if (mounted.current && token === lockGenRef.current) {
          setActivityLoading(false);
          setActivityMore(false);
        }
      }
    },
    [api, canWriteSecrets],
  );

  useEffect(() => {
    if (locked || segment !== 'activity') return;
    if (activity === null && !activityLoading && !activityOlder && !activityError) {
      void loadActivity();
    }
  }, [locked, segment, activity, activityLoading, activityOlder, activityError, loadActivity]);

  const showCopiedNotice = () => {
    setCopyNotice(VAULT_COPIED_NOTICE);
    clearNoticeTimer();
    noticeTimer.current = setTimeout(() => {
      noticeTimer.current = null;
      if (mounted.current) setCopyNotice(null);
    }, CLIPBOARD_CLEAR_MS);
  };

  const copySecret = async (value: string) => {
    if (!value) {
      setError('There is no value to copy for this entry.');
      return;
    }
    const token = lockGenRef.current;
    try {
      await guard.copy(value);
      if (canWriteSecrets(token)) {
        setError(null);
        showCopiedNotice();
      }
    } catch {
      if (canWriteSecrets(token)) setError('Could not copy. Select the value and copy it by hand.');
    }
  };

  const closeDetail = () => {
    setSelected(null);
    setDetails(null);
    setDetailsError(null);
    setRevealedPassword(null);
    setShownPassword(false);
    setRevealedCard(null);
    setShownCard(false);
  };

  const openEntry = async (entry: VaultListEntry) => {
    setSelected(entry);
    setDetails(null);
    setDetailsError(null);
    setDetailsLoading(true);
    setRevealedPassword(null);
    setShownPassword(false);
    setRevealedCard(null);
    setShownCard(false);
    setError(null);
    const token = lockGenRef.current;
    try {
      const raw = await api.getVaultEntryDetails(entry.id);
      if (!canWriteSecrets(token)) return;
      if (!raw || typeof raw !== 'object') {
        setDetailsError('The server sent details the app could not read.');
        return;
      }
      setDetails(raw as VaultEntryDetails);
    } catch (caught) {
      if (!canWriteSecrets(token)) return;
      setDetailsError(vaultErrorMessage(caught, 'Could not open this saved entry.'));
    } finally {
      if (mounted.current && token === lockGenRef.current) setDetailsLoading(false);
    }
  };

  const fetchPassword = async (): Promise<string | null> => {
    if (!selected || selected.kind !== 'login') return null;
    if (revealedPassword !== null) return revealedPassword;
    const token = lockGenRef.current;
    setRevealedPassword(null);
    setBusyAction('password');
    try {
      const answer = await api.getVaultEntryPassword(selected.id);
      const value = typeof answer?.password === 'string' ? answer.password : '';
      if (!canWriteSecrets(token)) return null;
      setRevealedPassword(value);
      return value;
    } catch (caught) {
      if (canWriteSecrets(token)) {
        setRevealedPassword(null);
        setDetailsError(vaultErrorMessage(caught, 'Could not read the password.'));
      }
      return null;
    } finally {
      if (mounted.current && token === lockGenRef.current) setBusyAction(null);
    }
  };

  const fetchCardNumber = async (): Promise<string | null> => {
    if (!selected || selected.kind !== 'card') return null;
    if (revealedCard !== null) return revealedCard;
    const token = lockGenRef.current;
    setRevealedCard(null);
    setBusyAction('card-number');
    try {
      const answer = await api.getVaultCardNumber(selected.id);
      const value = typeof answer?.cardNumber === 'string' ? answer.cardNumber : '';
      if (!canWriteSecrets(token)) return null;
      setRevealedCard(value);
      return value;
    } catch (caught) {
      if (canWriteSecrets(token)) {
        setRevealedCard(null);
        setDetailsError(vaultErrorMessage(caught, 'Could not read the card number.'));
      }
      return null;
    } finally {
      if (mounted.current && token === lockGenRef.current) setBusyAction(null);
    }
  };

  const togglePassword = async () => {
    if (shownPassword) {
      setShownPassword(false);
      setRevealedPassword(null);
      return;
    }
    const value = await fetchPassword();
    if (value !== null && mounted.current && unlockedRef.current) setShownPassword(true);
  };

  const toggleCardNumber = async () => {
    if (shownCard) {
      setShownCard(false);
      setRevealedCard(null);
      return;
    }
    const value = await fetchCardNumber();
    if (value !== null && mounted.current && unlockedRef.current) setShownCard(true);
  };

  const copyPassword = async () => {
    const value = await fetchPassword();
    if (value !== null) await copySecret(value);
  };

  const copyCardNumber = async () => {
    const value = await fetchCardNumber();
    if (value !== null) await copySecret(value);
  };

  const copyUsername = async (username: string) => {
    await copySecret(username);
  };

  const openAddLogin = () => {
    setFormError(null);
    setLoginForm(EMPTY_LOGIN_FORM);
    setForm({ kind: 'add-login' });
  };

  const openAddCard = () => {
    setFormError(null);
    setCardForm(EMPTY_CARD_FORM);
    setForm({ kind: 'add-card' });
  };

  const openImport = () => {
    setImportError(null);
    setImportText('');
    setForm({ kind: 'import' });
  };

  const closeForm = () => {
    setForm({ kind: 'none' });
    setLoginForm(EMPTY_LOGIN_FORM);
    setCardForm(EMPTY_CARD_FORM);
    setImportText('');
    setFormError(null);
    setImportError(null);
    setFormBusy(false);
    editSnapshot.current = null;
  };

  const openEdit = () => {
    if (!details) return;
    setFormError(null);
    editSnapshot.current = details;
    if (details.kind === 'card') {
      setCardForm({
        label: details.label,
        cardholder: details.cardholder,
        cardNumber: '',
        expiryMonth: String(details.expiryMonth),
        expiryYear: String(details.expiryYear),
      });
      setForm({ kind: 'edit-card', id: details.id });
    } else {
      setLoginForm({
        label: details.label,
        origin: details.origin,
        username: details.username ?? '',
        password: '',
        authenticatorKey: '',
      });
      setForm({ kind: 'edit-login', id: details.id });
    }
    closeDetail();
  };

  const saveLogin = async () => {
    if (formBusy || (form.kind !== 'add-login' && form.kind !== 'edit-login')) return;
    setFormError(null);
    const editingLogin = form.kind === 'edit-login';
    const snapshot = editSnapshot.current;
    const existing = editingLogin && snapshot && snapshot.kind === 'login' ? snapshot : null;
    const checked = validateLoginDraft(loginForm, {
      keepPassword: Boolean(existing?.hasPassword),
    });
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    setFormBusy(true);
    try {
      if (editingLogin && form.kind === 'edit-login') {
        const body: VaultLoginUpdate = {
          kind: 'login',
          label: checked.body.label,
          username: checked.body.username,
          ...(checked.body.password ? { password: checked.body.password } : {}),
          ...(checked.body.authenticatorKey ? { authenticatorKey: checked.body.authenticatorKey } : {}),
        };
        await api.updateVaultEntry(form.id, body);
        setNote('Login saved.');
      } else {
        const body: VaultLoginInput = checked.body;
        await api.createVaultEntry(body);
        setNote('Login saved on your PC.');
      }
      setLoginForm(EMPTY_LOGIN_FORM);
      setForm({ kind: 'none' });
      editSnapshot.current = null;
      setActivity(null);
      await loadVault();
    } catch (caught) {
      if (mounted.current) setFormError(vaultErrorMessage(caught, 'Could not save this login.'));
    } finally {
      if (mounted.current) setFormBusy(false);
    }
  };

  const saveCard = async () => {
    if (formBusy || (form.kind !== 'add-card' && form.kind !== 'edit-card')) return;
    setFormError(null);
    const editingCard = form.kind === 'edit-card';
    const checked = validateCardDraft(cardForm, { allowEmptyNumber: editingCard });
    if (!checked.ok) {
      setFormError(checked.error);
      return;
    }
    setFormBusy(true);
    try {
      if (editingCard && form.kind === 'edit-card') {
        const body: VaultCardUpdate = checked.body;
        await api.updateVaultEntry(form.id, body);
        setNote('Card saved.');
      } else {
        const body: VaultCardInput = {
          kind: 'card',
          label: checked.body.label,
          cardholder: checked.body.cardholder,
          expiryMonth: checked.body.expiryMonth,
          expiryYear: checked.body.expiryYear,
          cardNumber: checked.body.cardNumber ?? '',
        };
        await api.createVaultEntry(body);
        setNote('Card saved on your PC.');
      }
      setCardForm(EMPTY_CARD_FORM);
      setForm({ kind: 'none' });
      editSnapshot.current = null;
      setActivity(null);
      await loadVault();
    } catch (caught) {
      if (mounted.current) setFormError(vaultErrorMessage(caught, 'Could not save this card.'));
    } finally {
      if (mounted.current) setFormBusy(false);
    }
  };

  const deleteEntry = async (entry: VaultListEntry) => {
    if (busyAction) return;
    setBusyAction('delete');
    setError(null);
    try {
      await api.deleteVaultEntry(entry.id);
      if (!mounted.current) return;
      closeDetail();
      setNote(entry.kind === 'card' ? 'Card deleted.' : 'Login deleted.');
      setActivity(null);
      await loadVault();
    } catch (caught) {
      if (mounted.current) setError(vaultErrorMessage(caught, 'Could not delete this entry.'));
    } finally {
      if (mounted.current) setBusyAction(null);
    }
  };

  const confirmDelete = (entry: VaultListEntry) => {
    if (busyAction) return;
    const kindWord = entry.kind === 'card' ? 'card' : 'login';
    alert(
      `Delete this saved ${kindWord}?`,
      `“${entry.label}” is removed from your PC. This cannot be undone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            void deleteEntry(entry);
          },
        },
      ],
    );
  };

  const pickImportFile = async () => {
    if (formBusy) return;
    setImportError(null);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: ['text/csv', 'text/comma-separated-values', 'text/plain', 'application/json'],
        copyToCacheDirectory: true,
        multiple: false,
      });
      if (result.canceled) return;
      const asset = result.assets[0];
      if (!asset) return;
      const picked = new File(asset.uri);
      try {
        const text = await picked.text();
        if (!mounted.current) return;
        setImportText(text);
      } finally {
        try {
          picked.delete();
        } catch {
          // The cache copy could not be removed; the import text lives only in memory.
        }
      }
    } catch {
      if (mounted.current) setImportError('Could not read the file. Paste the CSV text instead.');
    }
  };

  const runImport = async () => {
    if (formBusy) return;
    setImportError(null);
    const parsed = parseVaultCsvLogins(importText);
    if (!parsed.ok) {
      setImportError(parsed.error ?? 'No logins were found in that file.');
      return;
    }
    setFormBusy(true);
    try {
      const result = await api.importVaultLogins(parsed.logins);
      if (!mounted.current) return;
      const skippedByFile = parsed.skipped;
      const totalSkipped = skippedByFile + Number(result?.skipped ?? 0);
      const summary = summarizeVaultImport({
        imported: Number(result?.imported ?? 0),
        existing: Number(result?.existing ?? 0),
        skipped: totalSkipped,
        authenticatorKeys: Number(result?.authenticatorKeys ?? 0),
      });
      // The pasted CSV text is cleared at once: no secret stays in state.
      setImportText('');
      closeForm();
      setNote(summary);
      setActivity(null);
      await loadVault();
    } catch (caught) {
      if (mounted.current) {
        setImportError(vaultErrorMessage(caught, 'Could not import these logins.'));
      }
    } finally {
      if (mounted.current) setFormBusy(false);
    }
  };

  const refreshAll = async () => {
    if (busyAction) return;
    setBusyAction('refresh');
    setError(null);
    setActivity(null);
    await loadVault();
    if (mounted.current) setBusyAction(null);
  };

  const visibleEntries = useMemo(() => {
    const list = entries ?? [];
    const wanted = segment === 'cards' ? list.filter((entry) => entry.kind === 'card') : list.filter((entry) => entry.kind === 'login');
    return filterVaultEntries(wanted, query);
  }, [entries, segment, query]);

  const handleBack = () => {
    if (form.kind !== 'none') {
      closeForm();
      return;
    }
    if (selected) {
      closeDetail();
      return;
    }
    goBackSafe();
  };

  const renderInitialTile = (text: string) => (
    <View
      style={{
        width: 40,
        height: 40,
        borderRadius: 10,
        backgroundColor: colors.surfaceSage,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>{initialFor(text)}</Text>
    </View>
  );

  const renderRow = (entry: VaultListEntry) => {
    const isCard = entry.kind === 'card';
    const title = entry.label || (isCard ? 'Saved card' : vaultOriginHost(entry.origin));
    const subtitle = isCard
      ? `${entry.brand} · ${maskCardNumber(entry.last4)}`
      : [vaultOriginHost(entry.origin), entry.username || entry.usernameHint].filter(Boolean).join(' · ');
    const titleDir = directionStyle(title);
    const subtitleDir = directionStyle(subtitle);
    return (
      <Pressable
        key={entry.id}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${subtitle}`}
        accessibilityHint="Opens this saved entry"
        onPress={() => void openEntry(entry)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing.md,
          minHeight: 64,
          padding: spacing.md,
          borderRadius: radii.card,
          borderWidth: hairline,
          borderColor: colors.line,
          backgroundColor: colors.surface,
        }}
      >
        {isCard ? (
          renderInitialTile(entry.brand || entry.label)
        ) : failedIcons[entry.id] ? (
          renderInitialTile(vaultOriginHost(entry.origin))
        ) : (
          <Image
            accessibilityIgnoresInvertColors
            source={makeImageSource(vaultEntryIconUrl(entry.id))}
            onError={() => {
              if (mounted.current) setFailedIcons((current) => ({ ...current, [entry.id]: true }));
            }}
            style={{ width: 40, height: 40, borderRadius: 10, backgroundColor: colors.surfaceSage }}
          />
        )}
        <View style={{ flex: 1, gap: 2 }}>
          <Text
            numberOfLines={1}
            style={{
              ...typeScale.message,
              color: colors.ink,
              writingDirection: titleDir.writingDirection,
              textAlign: titleDir.textAlign,
            }}
          >
            {title}
          </Text>
          <Text
            numberOfLines={1}
            style={{
              ...typeScale.secondary,
              color: colors.inkMuted,
              writingDirection: subtitleDir.writingDirection,
              textAlign: subtitleDir.textAlign,
            }}
          >
            {subtitle}
          </Text>
        </View>
      </Pressable>
    );
  };

  const renderForm = () => {
    if (form.kind === 'import') {
      return (
        <>
          <View style={{ gap: spacing.sm }}>
            <Heading>Import logins</Heading>
            <Secondary>
              Pick a .csv or .json file exported from Chrome, 1Password or Bitwarden, or paste the
              CSV text here. My Agent saves the logins on your PC only. The text is cleared right
              after the import.
            </Secondary>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Pick a .csv file"
              variant="outline"
              fullWidth={false}
              disabled={formBusy}
              onPress={() => void pickImportFile()}
              accessibilityHint="Opens the phone file picker for a CSV or JSON login file"
            />
          </View>
          <Field
            label="CSV or JSON logins"
            value={importText}
            onChangeText={setImportText}
            placeholder="name,url,username,password"
            multiline
            textStyle={{ minHeight: 140, textAlignVertical: 'top' }}
            maxLength={5_000_000}
            accessibilityLabel="Paste CSV or JSON logins"
          />
          {importError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {importError}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label="Import logins"
              loading={formBusy}
              disabled={formBusy}
              fullWidth={false}
              onPress={() => void runImport()}
              accessibilityHint="Sends the parsed logins to your PC"
            />
            <Button
              label="Cancel"
              variant="ghost"
              fullWidth={false}
              disabled={formBusy}
              onPress={closeForm}
            />
          </View>
        </>
      );
    }
    if (form.kind === 'add-card' || form.kind === 'edit-card') {
      const editing = form.kind === 'edit-card';
      return (
        <>
          <View style={{ gap: spacing.sm }}>
            <Heading>{editing ? 'Edit card' : 'Add card'}</Heading>
            <Secondary>
              The card number is kept on your PC only and stays masked until you tap Show or Copy.
            </Secondary>
          </View>
          <Field
            label="Name"
            value={cardForm.label}
            onChangeText={(value) => setCardForm((current) => ({ ...current, label: value }))}
            placeholder="Everyday card"
            autoCapitalize="words"
            maxLength={100}
          />
          <Field
            label="Name on the card"
            value={cardForm.cardholder}
            onChangeText={(value) => setCardForm((current) => ({ ...current, cardholder: value }))}
            placeholder="Alex Morgan"
            autoCapitalize="words"
            maxLength={200}
          />
          <Field
            label={editing ? 'New card number (optional)' : 'Card number'}
            value={cardForm.cardNumber}
            onChangeText={(value) =>
              setCardForm((current) => ({ ...current, cardNumber: formatCardNumber(value) }))
            }
            placeholder={editing ? 'Leave empty to keep the saved number' : '4242 4242 4242 4242'}
            keyboardType="number-pad"
            maxLength={40}
          />
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <View style={{ flex: 1 }}>
              <Field
                label="Expiry month"
                value={cardForm.expiryMonth}
                onChangeText={(value) => setCardForm((current) => ({ ...current, expiryMonth: value }))}
                placeholder="8"
                keyboardType="number-pad"
                maxLength={2}
              />
            </View>
            <View style={{ flex: 1 }}>
              <Field
                label="Expiry year"
                value={cardForm.expiryYear}
                onChangeText={(value) => setCardForm((current) => ({ ...current, expiryYear: value }))}
                placeholder="2029"
                keyboardType="number-pad"
                maxLength={4}
              />
            </View>
          </View>
          {formError ? (
            <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
              {formError}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label={editing ? 'Save card' : 'Add card'}
              loading={formBusy}
              disabled={formBusy}
              fullWidth={false}
              onPress={() => void saveCard()}
              accessibilityHint="Saves this card on your PC"
            />
            <Button
              label="Cancel"
              variant="ghost"
              fullWidth={false}
              disabled={formBusy}
              onPress={closeForm}
            />
          </View>
        </>
      );
    }
    const editing = form.kind === 'edit-login';
    return (
      <>
        <View style={{ gap: spacing.sm }}>
          <Heading>{editing ? 'Edit login' : 'Add login'}</Heading>
          <Secondary>
            The password is kept on your PC only and stays masked until you tap Show or Copy.
          </Secondary>
        </View>
        <Field
          label="Name"
          value={loginForm.label}
          onChangeText={(value) => setLoginForm((current) => ({ ...current, label: value }))}
          placeholder="Example account"
          autoCapitalize="sentences"
          maxLength={100}
        />
        <Field
          label="Website address"
          value={loginForm.origin}
          onChangeText={(value) => setLoginForm((current) => ({ ...current, origin: value }))}
          placeholder="https://example.com"
          keyboardType="url"
          autoCapitalize="none"
          maxLength={2048}
        />
        <Field
          label="Username or email"
          value={loginForm.username}
          onChangeText={(value) => setLoginForm((current) => ({ ...current, username: value }))}
          placeholder="alex@example.com"
          autoCapitalize="none"
          maxLength={256}
        />
        <Field
          label={editing ? 'New password (optional)' : 'Password'}
          value={loginForm.password}
          onChangeText={(value) => setLoginForm((current) => ({ ...current, password: value }))}
          placeholder={editing ? 'Leave empty to keep the saved password' : 'Password'}
          secureTextEntry
          autoCapitalize="none"
          maxLength={1024}
        />
        <Field
          label="Authenticator key (optional)"
          value={loginForm.authenticatorKey}
          onChangeText={(value) =>
            setLoginForm((current) => ({ ...current, authenticatorKey: value }))
          }
          placeholder="Setup key or otpauth:// link"
          autoCapitalize="none"
          maxLength={2048}
        />
        {formError ? (
          <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
            {formError}
          </Text>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          <Button
            label={editing ? 'Save login' : 'Add login'}
            loading={formBusy}
            disabled={formBusy}
            fullWidth={false}
            onPress={() => void saveLogin()}
            accessibilityHint="Saves this login on your PC"
          />
          <Button
            label="Cancel"
            variant="ghost"
            fullWidth={false}
            disabled={formBusy}
            onPress={closeForm}
          />
        </View>
      </>
    );
  };

  const renderDetail = () => {
    if (detailsLoading) return <Secondary>Loading…</Secondary>;
    if (detailsError) {
      return (
        <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
          {detailsError}
        </Text>
      );
    }
    if (!details) return null;
    if (details.kind === 'card') {
      const cardDetails: VaultCardDetails = details;
      const cardText =
        shownCard && revealedCard !== null
          ? formatCardNumber(revealedCard)
          : maskCardNumber(cardDetails.last4);
      return (
        <>
          <View style={{ gap: 4 }}>
            <Secondary>{isolateBidi(cardDetails.brand)} · {maskCardNumber(cardDetails.last4)}</Secondary>
            <Secondary>
              {isolateBidi(cardDetails.cardholder)} · Expires {cardDetails.expiryMonth}/{cardDetails.expiryYear}
            </Secondary>
          </View>
          <View style={{ gap: 2 }}>
            <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Card number</Text>
            <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
              {cardText}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
            <Button
              label={shownCard ? 'Hide' : 'Show'}
              variant="outline"
              fullWidth={false}
              loading={busyAction === 'card-number'}
              disabled={busyAction !== null}
              onPress={() => void toggleCardNumber()}
              accessibilityHint="Shows or hides the saved card number"
            />
            <Button
              label="Copy"
              variant="outline"
              fullWidth={false}
              disabled={busyAction !== null}
              onPress={() => void copyCardNumber()}
              accessibilityHint="Copies the card number; it leaves the clipboard after 30 seconds"
            />
          </View>
          <DetailActions
            busy={busyAction !== null}
            onEdit={openEdit}
            onDelete={() => confirmDelete(details)}
          />
        </>
      );
    }
    const loginDetails: VaultLoginDetails = details;
    const passwordText =
      shownPassword && revealedPassword !== null ? revealedPassword : '••••••••';
    return (
      <>
        <View style={{ gap: 4 }}>
          <Secondary>{isolateBidi(loginDetails.origin)}</Secondary>
          <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
            {isolateBidi(loginDetails.username || 'No username saved')}
          </Text>
        </View>
        <View style={{ gap: 2 }}>
          <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>Password</Text>
          <Text selectable style={{ ...typeScale.message, color: colors.ink }}>
            {loginDetails.hasPassword ? passwordText : 'No password saved'}
          </Text>
        </View>
        {loginDetails.hasAuthenticator ? (
          <Secondary>An authenticator key is saved for this login.</Secondary>
        ) : null}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
          {loginDetails.username ? (
            <Button
              label="Copy username"
              variant="outline"
              fullWidth={false}
              disabled={busyAction !== null}
              onPress={() => void copyUsername(loginDetails.username)}
              accessibilityHint="Copies the username; it leaves the clipboard after 30 seconds"
            />
          ) : null}
          {loginDetails.hasPassword ? (
            <>
              <Button
                label={shownPassword ? 'Hide' : 'Show'}
                variant="outline"
                fullWidth={false}
                loading={busyAction === 'password'}
                disabled={busyAction !== null}
                onPress={() => void togglePassword()}
                accessibilityHint="Shows or hides the saved password"
              />
              <Button
                label="Copy"
                variant="outline"
                fullWidth={false}
                disabled={busyAction !== null}
                onPress={() => void copyPassword()}
                accessibilityHint="Copies the password; it leaves the clipboard after 30 seconds"
              />
            </>
          ) : null}
        </View>
        <DetailActions busy={busyAction !== null} onEdit={openEdit} onDelete={() => confirmDelete(details)} />
      </>
    );
  };

  const renderActivity = () => {
    if (activityLoading) return <Secondary>Loading…</Secondary>;
    if (activityOlder) return <Secondary>{VAULT_OLDER_SERVER_MESSAGE}</Secondary>;
    if (activityError) {
      return (
        <View style={{ gap: spacing.sm }}>
          <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
            {activityError}
          </Text>
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Try again"
              variant="outline"
              fullWidth={false}
              onPress={() => void loadActivity()}
            />
          </View>
        </View>
      );
    }
    if (!activity) return null;
    return (
      <>
        <Secondary>
          This week: {activity.week.signIns} sign-ins, {activity.week.payments} card payments,{' '}
          {activity.week.held} held.
        </Secondary>
        {activity.entries.length === 0 ? (
          <Secondary>No login or card activity yet.</Secondary>
        ) : (
          activity.entries.map((entry) => {
            const line = formatVaultActivityRow(entry);
            const dir = directionStyle(line);
            return (
              <View
                key={entry.id}
                style={{
                  padding: spacing.md,
                  borderRadius: radii.card,
                  borderWidth: hairline,
                  borderColor: colors.line,
                  backgroundColor: colors.surface,
                }}
              >
                <Text
                  style={{
                    ...typeScale.secondary,
                    color: colors.ink,
                    writingDirection: dir.writingDirection,
                    textAlign: dir.textAlign,
                  }}
                >
                  {line}
                </Text>
              </View>
            );
          })
        )}
        {activity.next ? (
          <View style={{ flexDirection: 'row' }}>
            <Button
              label="Load more"
              variant="outline"
              fullWidth={false}
              loading={activityMore}
              disabled={activityMore}
              onPress={() => void loadActivity(activity.next)}
              accessibilityHint="Loads older vault activity"
            />
          </View>
        ) : null}
      </>
    );
  };

  const renderCopyNotice = () =>
    copyNotice ? (
      <View
        accessibilityLiveRegion="polite"
        style={{
          paddingHorizontal: spacing.md,
          paddingVertical: spacing.sm,
          borderRadius: radii.card,
          backgroundColor: colors.surfaceSage,
        }}
      >
        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
          {copyNotice}
        </Text>
      </View>
    ) : null;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader
        title="Passwords & cards"
        onBack={handleBack}
        right={
          !locked ? (
            <Button
              label="Lock"
              variant="outline"
              fullWidth={false}
              icon={<Lock size={18} color={colors.ink} strokeWidth={1.75} />}
              onPress={() => lockNow()}
              accessibilityHint="Locks the vault and clears copied values from the clipboard"
            />
          ) : undefined
        }
      />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}

      {locked ? (
        <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}>
          <View
            style={{
              gap: spacing.sm,
              padding: spacing.lg,
              borderRadius: radii.card,
              borderWidth: hairline,
              borderColor: colors.line,
              backgroundColor: colors.surface,
            }}
          >
            <Heading>Unlock to view saved logins and cards</Heading>
            <Secondary>{VAULT_PRIVACY_NOTE}</Secondary>
            <Button
              label="Unlock with fingerprint or screen lock"
              loading={authBusy}
              disabled={authBusy}
              onPress={() => void attemptUnlock()}
              accessibilityHint="Asks the phone to confirm it is you"
            />
            {authError ? (
              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                {authError}
              </Text>
            ) : null}
          </View>
        </ScrollView>
      ) : form.kind !== 'none' ? (
        <KeyboardAvoider>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md }}
          >
            {renderForm()}
          </ScrollView>
        </KeyboardAvoider>
      ) : (
        <>
          <KeyboardAvoider>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.md }}
            >
              {renderCopyNotice()}

              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <ChoiceChip
                  label="Logins"
                  selected={segment === 'logins'}
                  onPress={() => setSegment('logins')}
                  accessibilityHint="Shows saved logins"
                />
                <ChoiceChip
                  label="Cards"
                  selected={segment === 'cards'}
                  onPress={() => setSegment('cards')}
                  accessibilityHint="Shows saved cards"
                />
                <ChoiceChip
                  label="Activity"
                  selected={segment === 'activity'}
                  onPress={() => setSegment('activity')}
                  accessibilityHint="Shows who used saved logins and cards and when"
                />
              </View>

              {segment !== 'activity' ? (
                <>
                  <SearchField
                    value={query}
                    onChangeText={setQuery}
                    placeholder="Search by site, name or username"
                    accessibilityLabel="Search saved logins and cards"
                  />
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                    <Button
                      label="Add login"
                      variant="outline"
                      fullWidth={false}
                      onPress={openAddLogin}
                      accessibilityHint="Opens the form to add a saved login"
                    />
                    <Button
                      label="Add card"
                      variant="outline"
                      fullWidth={false}
                      onPress={openAddCard}
                      accessibilityHint="Opens the form to add a saved card"
                    />
                    <Button
                      label="Import"
                      variant="outline"
                      fullWidth={false}
                      onPress={openImport}
                      accessibilityHint="Opens the import form for a CSV or JSON login file"
                    />
                  </View>
                </>
              ) : null}

              {listError ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                  {listError}
                </Text>
              ) : null}
              {listOlder ? <Secondary>{VAULT_OLDER_SERVER_MESSAGE}</Secondary> : null}
              {error ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.error }}>
                  {error}
                </Text>
              ) : null}
              {note ? <Secondary>{note}</Secondary> : null}

              {segment === 'activity' ? (
                renderActivity()
              ) : listLoading && !entries ? (
                <Secondary>Loading…</Secondary>
              ) : (
                <>
                  {!listError && !listOlder && entries !== null && visibleEntries.length === 0 ? (
                    <Secondary>
                      {query.trim()
                        ? 'Nothing matches that search.'
                        : segment === 'cards'
                          ? 'No saved cards yet.'
                          : 'No saved logins yet.'}
                    </Secondary>
                  ) : null}
                  {visibleEntries.map(renderRow)}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                    <Button
                      label="Refresh"
                      variant="ghost"
                      fullWidth={false}
                      loading={busyAction === 'refresh'}
                      disabled={busyAction !== null}
                      onPress={() => void refreshAll()}
                      accessibilityHint="Reloads saved logins and cards from your PC"
                    />
                  </View>
                </>
              )}
            </ScrollView>
          </KeyboardAvoider>
          <Sheet
            visible={selected !== null}
            onClose={closeDetail}
            title={selected ? selected.label || (selected.kind === 'card' ? 'Saved card' : 'Saved login') : 'Details'}
          >
            <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, paddingBottom: spacing.xxl }}>
              {renderCopyNotice()}
              {renderDetail()}
            </ScrollView>
          </Sheet>
        </>
      )}
    </SafeAreaView>
  );
}

function DetailActions({
  busy,
  onEdit,
  onDelete,
}: {
  busy: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
      <Button
        label="Edit"
        variant="outline"
        fullWidth={false}
        disabled={busy}
        onPress={onEdit}
        accessibilityHint="Opens the form to change this saved entry"
      />
      <Button
        label="Delete"
        variant="outline"
        fullWidth={false}
        disabled={busy}
        onPress={onDelete}
        accessibilityHint="Asks for confirmation, then deletes this saved entry"
        style={{ borderColor: colors.error }}
      />
    </View>
  );
}

export default function VaultScreen() {
  return (
    <RequireSession>
      <VaultContent />
    </RequireSession>
  );
}
