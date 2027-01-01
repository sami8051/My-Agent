import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, Switch, Text, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  Button,
  ChoiceChip,
  Field,
  Heading,
  OfflineBar,
  ScreenHeader,
  Secondary,
  goBackSafe,
} from '../components/ui';
import { KeyboardAvoider } from '../components/Keyboard';
import { RequireSession } from '../components/TabScreen';
import { ApiError } from '../api/client';
import { getSession, saveSession } from '../api/session';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import { isolateBidi } from '../lib/bidi';
import {
  ACCOUNT_OLDER_SERVER_MESSAGE,
  ACCOUNT_READ_ERROR,
  ACCOUNT_SAVE_ERROR,
  ACCOUNT_THEME_OPTIONS,
  EMPTY_PROFILE_DRAFT,
  NEW_KEY_SAVED_LINE,
  PROFILE_COMPANY_SIZES,
  PROFILE_JOBS,
  PROFILE_ROLES,
  PROFILE_SCOPES,
  PROFILE_WHO_FOR,
  accountErrorMessage,
  accountUpdateBody,
  changedSession,
  keyErrorMessage,
  newAccessKey,
  normalizeProfileDraft,
  onboardingProfileBody,
  onboardingStatusLine,
  parseSession,
  profileAsksWhoFor,
  profileNameBody,
  profileSummaryLine,
  toggleChoice,
  validateOnboardingProfile,
  type ProfileDraft,
  type SessionProfile,
} from '../lib/account';
import type {
  AccountTheme,
  ProfileCompanySize,
  ProfileJob,
  ProfileRole,
  ProfileScope,
  ProfileWhoFor,
} from '../api/types';

type PrefChange = Parameters<typeof accountUpdateBody>[0];
type SetupStep = 'profile' | 'suggestions' | 'model' | 'finish' | 'welcome';

function pickSingle<T>(current: T | undefined, value: T): T | undefined {
  return current === value ? undefined : value;
}

function AccountContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow, serverUrl } = useApp();
  const params = useLocalSearchParams<{ tab?: string | string[] }>();
  const rawTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  const keyFocused = rawTab === 'key';

  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [profile, setProfile] = useState<SessionProfile | null>(null);

  const [nameDraft, setNameDraft] = useState('');
  const [nameError, setNameError] = useState<string | null>(null);
  const [nameNote, setNameNote] = useState<string | null>(null);

  const [prefBusy, setPrefBusy] = useState<string | null>(null);
  const [prefNote, setPrefNote] = useState<string | null>(null);
  const [prefError, setPrefError] = useState<string | null>(null);

  const [setupOpen, setSetupOpen] = useState(false);
  const [draft, setDraft] = useState<ProfileDraft>(EMPTY_PROFILE_DRAFT);
  const [setupBusy, setSetupBusy] = useState<SetupStep | null>(null);
  const [setupNote, setSetupNote] = useState<string | null>(null);
  const [setupError, setSetupError] = useState<string | null>(null);

  const [newKey, setNewKey] = useState('');
  const [keyBusy, setKeyBusy] = useState(false);
  const [keyNote, setKeyNote] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);

  const applySession = useCallback((raw: unknown) => {
    const parsed = parseSession(raw);
    if (!parsed) return;
    setProfile(parsed);
    setNameDraft(parsed.name);
  }, []);

  const load = useCallback(async () => {
    try {
      const raw = await api.getSession();
      const parsed = parseSession(raw);
      if (!parsed) {
        setProfile(null);
        setError(ACCOUNT_READ_ERROR);
        return;
      }
      setProfile(parsed);
      setNameDraft(parsed.name);
      setError(null);
      setOlder(false);
    } catch (caught) {
      setProfile(null);
      if (caught instanceof ApiError && (caught.status === 404 || caught.status === 405)) {
        setOlder(true);
        setError(null);
      } else {
        setError(accountErrorMessage(caught, ACCOUNT_READ_ERROR));
      }
    } finally {
      setLoading(false);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (profile) setSetupOpen(!profile.onboardingCompleted);
  }, [profile?.onboardingCompleted, profile?.user?.id]);

  const saveName = async () => {
    if (!profile || prefBusy) return;
    setNameError(null);
    setNameNote(null);
    const checked = profileNameBody(nameDraft);
    if (!checked.ok) {
      setNameError(checked.error);
      return;
    }
    setPrefBusy('name');
    try {
      const raw = await api.patchAccount(checked.body);
      applySession(raw);
      setNameNote('Your name was saved.');
    } catch (caught) {
      setNameError(accountErrorMessage(caught, ACCOUNT_SAVE_ERROR));
    } finally {
      setPrefBusy(null);
    }
  };

  const savePreference = async (key: string, change: PrefChange) => {
    if (prefBusy) return;
    setPrefBusy(key);
    setPrefError(null);
    setPrefNote(null);
    try {
      const raw = await api.patchAccount(accountUpdateBody(change));
      applySession(raw);
      setPrefNote('Saved.');
    } catch (caught) {
      setPrefError(accountErrorMessage(caught, ACCOUNT_SAVE_ERROR));
    } finally {
      setPrefBusy(null);
    }
  };

  const runSetupStep = async (step: SetupStep) => {
    if (setupBusy) return;
    setSetupError(null);
    setSetupNote(null);
    if (step === 'profile') {
      const problem = validateOnboardingProfile(draft);
      if (problem) {
        setSetupError(problem);
        return;
      }
    }
    setSetupBusy(step);
    try {
      if (step === 'profile') {
        await api.saveOnboardingProfile(onboardingProfileBody(draft));
        setSetupNote('Your profile answers were saved.');
      } else if (step === 'suggestions') {
        await api.requestOnboardingSuggestions();
        setSetupNote('My Agent will show starter ideas in your chat.');
      } else if (step === 'model') {
        await api.completeModelSetup();
        setSetupNote('Model setup is ready.');
      } else if (step === 'finish') {
        const raw = await api.patchAccount(accountUpdateBody({ onboardingCompleted: true }));
        applySession(raw);
        setSetupNote('Setup steps are complete.');
      } else {
        await api.sendWelcome();
        setSetupNote('My Agent will welcome you in your chat.');
      }
    } catch (caught) {
      setSetupError(accountErrorMessage(caught, 'This setup step could not be finished. Try again.'));
    } finally {
      setSetupBusy(null);
    }
  };

  const changeKey = async () => {
    if (keyBusy) return;
    setKeyError(null);
    setKeyNote(null);
    const checked = newAccessKey(newKey);
    if (!checked.ok) {
      setKeyError(checked.error);
      return;
    }
    const base = serverUrl ?? getSession()?.baseUrl ?? null;
    if (!base) {
      setKeyError('Connect to your PC first.');
      return;
    }
    setKeyBusy(true);
    try {
      // Test the new key first. POST /api/access answers 404 on desktop mode or
      // older servers; then GET /api/session with the candidate key checks it.
      const result = await api.checkAccessKey(checked.value);
      if (result === 'unavailable') await api.testSessionKey(checked.value);
      // Only a working key overwrites the saved one in secure storage.
      await saveSession(changedSession(base, checked.value));
      setNewKey('');
      setKeyNote(NEW_KEY_SAVED_LINE);
    } catch (caught) {
      setKeyError(keyErrorMessage(caught, ACCOUNT_SAVE_ERROR));
    } finally {
      setKeyBusy(false);
    }
  };

  const chooseScope = (id: ProfileScope) =>
    setDraft((current) =>
      normalizeProfileDraft({ ...current, scope: pickSingle(current.scope, id) }),
    );
  const chooseRole = (id: ProfileRole) =>
    setDraft((current) =>
      normalizeProfileDraft({
        ...current,
        roles: toggleChoice(current.roles, id, true) as ProfileRole[],
      }),
    );
  const chooseWhoFor = (id: ProfileWhoFor) =>
    setDraft((current) => ({ ...current, whoFor: pickSingle(current.whoFor, id) }));
  const chooseCompanySize = (id: ProfileCompanySize) =>
    setDraft((current) => ({ ...current, companySize: pickSingle(current.companySize, id) }));
  const chooseJob = (id: ProfileJob) =>
    setDraft((current) => ({
      ...current,
      jobs: toggleChoice(current.jobs, id, true) as ProfileJob[],
    }));

  const asksWhoFor = profileAsksWhoFor(draft.scope, draft.roles);
  const profileLine = profile ? profileSummaryLine(profile) : '';
  const setupStepButton = (step: SetupStep, label: string, hint: string) => (
    <Button
      key={step}
      label={label}
      variant="outline"
      fullWidth={false}
      loading={setupBusy === step}
      disabled={setupBusy !== null && setupBusy !== step}
      onPress={() => void runSetupStep(step)}
      accessibilityHint={hint}
    />
  );

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Account & profile" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
          {loading ? (
            <Secondary>Loading…</Secondary>
          ) : older ? (
            <Secondary>{ACCOUNT_OLDER_SERVER_MESSAGE}</Secondary>
          ) : error ? (
            <View style={{ gap: spacing.sm }}>
              <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                {error}
              </Text>
              <View style={{ flexDirection: 'row' }}>
                <Button
                  label="Try again"
                  variant="outline"
                  fullWidth={false}
                  onPress={() => {
                    setLoading(true);
                    void load();
                  }}
                />
              </View>
            </View>
          ) : profile ? (
            <>
              <View style={{ gap: spacing.sm }}>
                <Heading>Profile</Heading>
                <Secondary>{profileLine}</Secondary>
                {profile.email ? (
                  <Text style={{ ...typeScale.secondary, color: colors.inkMuted }}>
                    {isolateBidi(profile.email)}
                  </Text>
                ) : null}
                <Field
                  label="Your name"
                  value={nameDraft}
                  onChangeText={setNameDraft}
                  placeholder="Your name"
                  autoCapitalize="words"
                  error={nameError ?? undefined}
                  maxLength={80}
                />
                <View style={{ flexDirection: 'row' }}>
                  <Button
                    label="Save name"
                    variant="outline"
                    fullWidth={false}
                    loading={prefBusy === 'name'}
                    disabled={prefBusy !== null}
                    onPress={() => void saveName()}
                    accessibilityHint="Saves your profile name on your PC"
                  />
                </View>
                {nameNote ? <Secondary>{nameNote}</Secondary> : null}
              </View>

              <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <Heading>Preferences</Heading>
                <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Look on your PC</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {ACCOUNT_THEME_OPTIONS.map((option) => (
                    <ChoiceChip
                      key={option.id}
                      label={option.label}
                      selected={profile.theme === option.id}
                      onPress={() => void savePreference('theme', { theme: option.id as AccountTheme })}
                      accessibilityHint="Saves the look My Agent uses on your PC"
                    />
                  ))}
                </View>
                {profile.capabilities.traces ? (
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 48 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ ...typeScale.message, color: colors.ink }}>Conversation traces</Text>
                      <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                        Keep notes of how My Agent answered for Activity & trust.
                      </Text>
                    </View>
                    <Switch
                      accessibilityLabel="Conversation traces"
                      value={profile.traces}
                      disabled={prefBusy !== null}
                      onValueChange={(value) => void savePreference('traces', { traces: value })}
                      trackColor={{ false: colors.line, true: colors.surfaceSage }}
                      thumbColor={profile.traces ? colors.accent : colors.inkMuted}
                    />
                  </View>
                ) : null}
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.md, minHeight: 48 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ ...typeScale.message, color: colors.ink }}>Share usage data</Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      Help improve My Agent with anonymous usage data.
                    </Text>
                  </View>
                  <Switch
                    accessibilityLabel="Share usage data"
                    value={profile.usageData}
                    disabled={prefBusy !== null}
                    onValueChange={(value) => void savePreference('usageData', { usageData: value })}
                    trackColor={{ false: colors.line, true: colors.surfaceSage }}
                    thumbColor={profile.usageData ? colors.accent : colors.inkMuted}
                  />
                </View>
                {prefError ? (
                  <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                    {prefError}
                  </Text>
                ) : null}
                {prefNote ? <Secondary>{prefNote}</Secondary> : null}
              </View>

              <View style={{ gap: spacing.sm, borderTopWidth: hairline, borderColor: colors.line, paddingTop: spacing.lg }}>
                <Heading>First steps</Heading>
                <Secondary>{onboardingStatusLine(profile)}</Secondary>
                {!setupOpen ? (
                  <View style={{ flexDirection: 'row' }}>
                    <Button
                      label="Run setup steps"
                      variant="outline"
                      fullWidth={false}
                      onPress={() => setSetupOpen(true)}
                      accessibilityHint="Opens the first-steps setup of My Agent"
                    />
                  </View>
                ) : (
                  <View style={{ gap: spacing.md }}>
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Where do you want help?</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      {PROFILE_SCOPES.map((option) => (
                        <ChoiceChip
                          key={option.id}
                          label={option.label}
                          selected={draft.scope === option.id}
                          onPress={() => chooseScope(option.id)}
                          accessibilityHint="Chooses where you want My Agent's help"
                        />
                      ))}
                    </View>
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>What do you do?</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      {PROFILE_ROLES.filter(
                        (option) =>
                          draft.scope === 'personal' ||
                          (option.id !== 'student' && option.id !== 'not_working'),
                      ).map((option) => (
                        <ChoiceChip
                          key={option.id}
                          label={option.label}
                          selected={draft.roles.includes(option.id)}
                          onPress={() => chooseRole(option.id)}
                          accessibilityHint="Chooses one of your roles"
                        />
                      ))}
                    </View>
                    <Field
                      label="Other role (optional)"
                      value={draft.roleText}
                      onChangeText={(value) => setDraft((current) => ({ ...current, roleText: value }))}
                      placeholder="Write your role in your own words"
                      maxLength={200}
                    />
                    {asksWhoFor ? (
                      <>
                        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Who is it for?</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          {PROFILE_WHO_FOR.map((option) => (
                            <ChoiceChip
                              key={option.id}
                              label={option.label}
                              selected={draft.whoFor === option.id}
                              onPress={() => chooseWhoFor(option.id)}
                              accessibilityHint="Chooses who your work is for"
                            />
                          ))}
                        </View>
                      </>
                    ) : null}
                    {draft.scope !== 'personal' ? (
                      <>
                        <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Company size</Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          {PROFILE_COMPANY_SIZES.map((option) => (
                            <ChoiceChip
                              key={option.id}
                              label={option.label}
                              selected={draft.companySize === option.id}
                              onPress={() => chooseCompanySize(option.id)}
                              accessibilityHint="Chooses the size of your company"
                            />
                          ))}
                        </View>
                      </>
                    ) : null}
                    <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>What should come off your plate first?</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      {PROFILE_JOBS.map((option) => (
                        <ChoiceChip
                          key={option.id}
                          label={option.label}
                          selected={draft.jobs.includes(option.id)}
                          onPress={() => chooseJob(option.id)}
                          accessibilityHint="Chooses one of the tasks My Agent can take"
                        />
                      ))}
                    </View>
                    <Field
                      label="Other task (optional)"
                      value={draft.jobsText}
                      onChangeText={(value) => setDraft((current) => ({ ...current, jobsText: value }))}
                      placeholder="Write a task in your own words"
                      maxLength={200}
                    />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                      {setupStepButton('profile', 'Save profile answers', 'Saves your first-steps profile answers on your PC')}
                      {setupStepButton('suggestions', 'Get starter suggestions', 'Asks My Agent to prepare starter ideas for your chat')}
                      {setupStepButton('model', 'Check model setup', 'Confirms the AI provider step of setup')}
                      {setupStepButton('finish', 'Finish setup', 'Marks setup as complete on your PC')}
                      {setupStepButton('welcome', 'Send welcome', 'Starts the welcome flow in your chat')}
                    </View>
                    {setupError ? (
                      <Text accessibilityRole="alert" style={{ ...typeScale.caption, color: colors.attention }}>
                        {setupError}
                      </Text>
                    ) : null}
                    {setupNote ? <Secondary>{setupNote}</Secondary> : null}
                    <View style={{ flexDirection: 'row' }}>
                      <Button
                        label="Hide setup steps"
                        variant="outline"
                        fullWidth={false}
                        onPress={() => setSetupOpen(false)}
                        accessibilityHint="Closes the first-steps setup"
                      />
                    </View>
                  </View>
                )}
              </View>

              <View
                style={{
                  gap: spacing.sm,
                  borderTopWidth: hairline,
                  borderColor: colors.line,
                  paddingTop: spacing.lg,
                }}
              >
                <Heading>Change access key</Heading>
                <Secondary>
                  Paste the new access key from My Agent. My Agent tests it before it replaces the
                  saved key on this phone. The saved key is never shown.
                </Secondary>
                <View
                  style={{
                    gap: spacing.sm,
                    borderWidth: hairline,
                    borderColor: keyFocused ? colors.accent : colors.line,
                    borderRadius: radii.card,
                    padding: spacing.md,
                  }}
                >
                  <Field
                    label="New access key"
                    value={newKey}
                    onChangeText={setNewKey}
                    placeholder="Paste the new access key"
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={256}
                    error={keyError ?? undefined}
                  />
                  <View style={{ flexDirection: 'row' }}>
                    <Button
                      label="Change access key"
                      variant="outline"
                      fullWidth={false}
                      loading={keyBusy}
                      disabled={keyBusy}
                      onPress={() => void changeKey()}
                      accessibilityHint="Tests the new access key and saves it when it works"
                    />
                  </View>
                  {keyNote ? <Secondary>{keyNote}</Secondary> : null}
                </View>
                <Secondary>
                  Your access key is kept in the phone's secure storage. It is never put in a link.
                </Secondary>
              </View>
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function AccountScreen() {
  return (
    <RequireSession>
      <AccountContent />
    </RequireSession>
  );
}
