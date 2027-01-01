import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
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
import { alert } from '../lib/alert';
import { OLDER_SERVER_MESSAGE } from '../lib/older-server';
import { useApp } from '../state/AppProvider';
import { useTheme } from '../theme/ThemeProvider';
import { hairline, radii, spacing, type as typeScale } from '../theme/tokens';
import {
  SHARED_SPACES_PRIVACY_NOTE,
  SHARED_SPACE_ROLE_OPTIONS,
  isOlderSpacesServer,
  parseProfilesResponse,
  parseSharedSpaceItems,
  parseSharedSpacesResponse,
  roleLabel,
  validateSharedSpaceName,
  type SharedSpaceItem,
  type SharedSpaceMember,
  type SharedSpaceRole,
  type SharedSpaceSummary,
  type SpaceProfile,
} from '../lib/shared-spaces-view';

const READ_ERROR = 'Shared spaces could not be read. Try again.';
const SAVE_ERROR = 'Shared spaces could not be saved. Try again.';

function errorText(caught: unknown, fallback: string): string {
  if (caught instanceof Error && caught.message.trim()) return caught.message.trim();
  return fallback;
}

function SpacesContent() {
  const { colors } = useTheme();
  const { api, online, refreshNow } = useApp();

  const [profiles, setProfiles] = useState<SpaceProfile[]>([]);
  const [spaces, setSpaces] = useState<SharedSpaceSummary[]>([]);
  const [itemsBySpace, setItemsBySpace] = useState<Record<string, SharedSpaceItem[]>>({});
  const [loading, setLoading] = useState(true);
  const [older, setOlder] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [inviteProfileId, setInviteProfileId] = useState<string | null>(null);
  const [inviteRole, setInviteRole] = useState<SharedSpaceRole>('can_view');
  const mounted = useRef(true);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const load = useCallback(async () => {
    try {
      const raw = await api.getSharedSpaces();
      const parsed = parseSharedSpacesResponse(raw);
      if (!mounted.current) return;
      if (!parsed) {
        setSpaces([]);
        setError(READ_ERROR);
        return;
      }
      setSpaces(parsed);
      setError(null);
      setOlder(false);
    } catch (caught) {
      if (!mounted.current) return;
      if (isOlderSpacesServer(caught)) {
        setOlder(true);
        setError(null);
        setSpaces([]);
      } else {
        setError(errorText(caught, READ_ERROR));
      }
    } finally {
      if (mounted.current) setLoading(false);
    }
    try {
      const rawProfiles = await api.getSpaceProfiles();
      const parsedProfiles = parseProfilesResponse(rawProfiles);
      if (mounted.current && parsedProfiles) setProfiles(parsedProfiles);
    } catch {
      // An older server has no profiles route; the space list still works.
    }
  }, [api]);

  const loadItems = useCallback(
    async (spaceId: string) => {
      try {
        const raw = await api.getSharedSpaceItems(spaceId);
        const parsed = parseSharedSpaceItems(raw);
        if (mounted.current && parsed) {
          setItemsBySpace((current) => ({ ...current, [spaceId]: parsed }));
        }
      } catch (caught) {
        if (mounted.current && isOlderSpacesServer(caught)) setOlder(true);
      }
    },
    [api],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const createSpace = async () => {
    if (busy) return;
    setError(null);
    setNote(null);
    const checked = validateSharedSpaceName(name);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    setBusy('create');
    try {
      await api.createSharedSpace({ name: checked.name, description: '' });
      setName('');
      setNote(`Shared space "${checked.name}" was created.`);
      await load();
    } catch (caught) {
      if (isOlderSpacesServer(caught)) setOlder(true);
      else setError(errorText(caught, SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const toggleExpand = (space: SharedSpaceSummary) => {
    setError(null);
    if (expandedId === space.id) {
      setExpandedId(null);
      return;
    }
    setExpandedId(space.id);
    void loadItems(space.id);
  };

  const inviteMember = async (space: SharedSpaceSummary) => {
    if (busy) return;
    if (!inviteProfileId) {
      setError('Pick a phone profile first.');
      return;
    }
    setError(null);
    setNote(null);
    setBusy(`invite:${space.id}`);
    try {
      await api.inviteSharedSpaceMember(space.id, { profileId: inviteProfileId, role: inviteRole });
      setNote(`The profile can now use "${space.name}".`);
      await load();
    } catch (caught) {
      if (isOlderSpacesServer(caught)) setOlder(true);
      else setError(errorText(caught, SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const changeRole = async (space: SharedSpaceSummary, member: SharedSpaceMember, role: SharedSpaceRole) => {
    if (busy || member.role === role) return;
    setError(null);
    setNote(null);
    setBusy(`role:${space.id}:${member.profileId}`);
    try {
      await api.updateSharedSpaceMemberRole(space.id, member.profileId, role);
      setNote(`${member.displayName} is now ${roleLabel(role)} in "${space.name}".`);
      await load();
    } catch (caught) {
      if (isOlderSpacesServer(caught)) setOlder(true);
      else setError(errorText(caught, SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const removeMember = async (space: SharedSpaceSummary, member: SharedSpaceMember) => {
    if (busy) return;
    setError(null);
    setNote(null);
    setBusy(`remove:${space.id}:${member.profileId}`);
    try {
      await api.removeSharedSpaceMember(space.id, member.profileId);
      setNote(`${member.displayName} was removed from "${space.name}".`);
      await load();
    } catch (caught) {
      if (isOlderSpacesServer(caught)) setOlder(true);
      else setError(errorText(caught, SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmRemoveMember = (space: SharedSpaceSummary, member: SharedSpaceMember) => {
    if (busy) return;
    alert(
      'Remove member?',
      `${member.displayName} will no longer see or use "${space.name}". The shared items stay in the space.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove member',
          style: 'destructive',
          onPress: () => {
            void removeMember(space, member);
          },
        },
      ],
    );
  };

  const deleteSpace = async (space: SharedSpaceSummary) => {
    if (busy) return;
    setError(null);
    setNote(null);
    setBusy(`delete:${space.id}`);
    try {
      await api.deleteSharedSpace(space.id);
      if (expandedId === space.id) setExpandedId(null);
      setNote(`Shared space "${space.name}" was deleted.`);
      await load();
    } catch (caught) {
      if (isOlderSpacesServer(caught)) setOlder(true);
      else setError(errorText(caught, SAVE_ERROR));
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const confirmDeleteSpace = (space: SharedSpaceSummary) => {
    if (busy) return;
    alert(
      'Delete this shared space?',
      `All shared items inside "${space.name}" are removed for every phone. Private chats, memory and accounts stay on each phone.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete space',
          style: 'destructive',
          onPress: () => {
            void deleteSpace(space);
          },
        },
      ],
    );
  };

  const cardStyle = {
    borderWidth: hairline,
    borderColor: colors.line,
    borderRadius: radii.card,
    backgroundColor: colors.surface,
    padding: spacing.md,
    gap: spacing.sm,
  } as const;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.background }} edges={['top', 'left', 'right', 'bottom']}>
      <ScreenHeader title="Shared spaces" onBack={goBackSafe} />
      {!online ? <OfflineBar onRetry={() => void refreshNow()} /> : null}
      <KeyboardAvoider>
        <ScrollView contentContainerStyle={{ padding: spacing.lg, paddingBottom: spacing.xxl, gap: spacing.xl }}>
          <View
            style={{
              gap: spacing.xs,
              borderWidth: hairline,
              borderColor: colors.line,
              borderRadius: radii.card,
              backgroundColor: colors.surfaceSage,
              padding: spacing.md,
            }}
          >
            <Text style={{ ...typeScale.secondary, color: colors.ink }}>
              {SHARED_SPACES_PRIVACY_NOTE}
            </Text>
          </View>

          {loading ? (
            <Secondary>Loading…</Secondary>
          ) : older ? (
            <Secondary>{OLDER_SERVER_MESSAGE}</Secondary>
          ) : (
            <>
              <View style={cardStyle}>
                <Heading>Create a shared space</Heading>
                <Field
                  label="Space name"
                  value={name}
                  onChangeText={setName}
                  placeholder="Family plans"
                  autoCapitalize="sentences"
                  maxLength={80}
                />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  <Button
                    label="Create"
                    loading={busy === 'create'}
                    disabled={busy !== null}
                    fullWidth={false}
                    onPress={() => void createSpace()}
                    accessibilityHint="Creates a shared space with this name"
                  />
                </View>
              </View>

              {spaces.length === 0 ? (
                <Secondary>No shared spaces yet. Create one above.</Secondary>
              ) : null}

              {spaces.map((space) => {
                const expanded = expandedId === space.id;
                const items = itemsBySpace[space.id] ?? space.items;
                const memberCount = `${space.members.length} ${space.members.length === 1 ? 'member' : 'members'}`;
                return (
                  <View key={space.id} style={cardStyle}>
                    <Text style={{ ...typeScale.message, color: colors.ink }}>{space.name}</Text>
                    <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                      {[memberCount, space.description].filter(Boolean).join(' · ')}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={expanded ? `Hide members of ${space.name}` : `Show members of ${space.name}`}
                      onPress={() => toggleExpand(space)}
                      style={{ minHeight: 48, justifyContent: 'center' }}
                    >
                      <Text style={{ ...typeScale.secondaryMedium, color: colors.accent }}>
                        {expanded ? 'Hide members' : 'Members and sharing'}
                      </Text>
                    </Pressable>

                    {expanded ? (
                      <View style={{ gap: spacing.md }}>
                        <View style={{ gap: spacing.sm }}>
                          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>Members</Text>
                          {space.members.length === 0 ? (
                            <Secondary>No phones have access yet.</Secondary>
                          ) : null}
                          {space.members.map((member) => (
                            <View
                              key={member.profileId}
                              style={{
                                gap: spacing.sm,
                                borderTopWidth: hairline,
                                borderColor: colors.line,
                                paddingTop: spacing.sm,
                              }}
                            >
                              <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                {member.displayName}
                              </Text>
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                                {SHARED_SPACE_ROLE_OPTIONS.map((option) => (
                                  <ChoiceChip
                                    key={option.id}
                                    label={option.label}
                                    selected={member.role === option.id}
                                    onPress={() => void changeRole(space, member, option.id)}
                                    accessibilityHint={option.hint}
                                  />
                                ))}
                              </View>
                              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                                <Button
                                  label="Remove member"
                                  variant="outline"
                                  fullWidth={false}
                                  disabled={busy !== null}
                                  onPress={() => confirmRemoveMember(space, member)}
                                  accessibilityHint={`Asks for confirmation, then removes ${member.displayName} from this space`}
                                />
                              </View>
                            </View>
                          ))}
                        </View>

                        <View style={{ gap: spacing.sm }}>
                          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                            Invite a phone profile
                          </Text>
                          {profiles.length === 0 ? (
                            <Secondary>Add a phone profile on your PC first.</Secondary>
                          ) : (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                              {profiles.map((profile) => (
                                <ChoiceChip
                                  key={profile.id}
                                  label={profile.displayName}
                                  selected={inviteProfileId === profile.id}
                                  onPress={() => setInviteProfileId(profile.id)}
                                  accessibilityHint="Selects this phone profile to invite"
                                />
                              ))}
                            </View>
                          )}
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                            {SHARED_SPACE_ROLE_OPTIONS.map((option) => (
                              <ChoiceChip
                                key={option.id}
                                label={option.label}
                                selected={inviteRole === option.id}
                                onPress={() => setInviteRole(option.id)}
                                accessibilityHint={option.hint}
                              />
                            ))}
                          </View>
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                            <Button
                              label="Invite"
                              variant="outline"
                              fullWidth={false}
                              loading={busy === `invite:${space.id}`}
                              disabled={busy !== null || !inviteProfileId}
                              onPress={() => void inviteMember(space)}
                              accessibilityHint="Adds the chosen profile to this shared space with the chosen role"
                            />
                          </View>
                        </View>

                        <View style={{ gap: spacing.sm }}>
                          <Text style={{ ...typeScale.secondaryMedium, color: colors.ink }}>
                            Shared items
                          </Text>
                          {items.length === 0 ? (
                            <Secondary>No shared items yet.</Secondary>
                          ) : (
                            items.map((item) => (
                              <View
                                key={item.id}
                                style={{
                                  gap: 2,
                                  borderTopWidth: hairline,
                                  borderColor: colors.line,
                                  paddingTop: spacing.sm,
                                }}
                              >
                                <Text style={{ ...typeScale.secondary, color: colors.ink }}>
                                  {item.title}
                                </Text>
                                {item.content ? (
                                  <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
                                    {item.content}
                                  </Text>
                                ) : null}
                              </View>
                            ))
                          )}
                        </View>

                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                          <Button
                            label="Delete space"
                            variant="outline"
                            fullWidth={false}
                            loading={busy === `delete:${space.id}`}
                            disabled={busy !== null}
                            onPress={() => confirmDeleteSpace(space)}
                            accessibilityHint={`Asks for confirmation, then deletes ${space.name}`}
                          />
                        </View>
                      </View>
                    ) : null}
                  </View>
                );
              })}

              {error ? (
                <Text accessibilityRole="alert" style={{ ...typeScale.secondary, color: colors.attention }}>
                  {error}
                </Text>
              ) : null}
              {note ? <Secondary>{note}</Secondary> : null}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                <Button
                  label="Refresh"
                  variant="outline"
                  fullWidth={false}
                  loading={busy === 'refresh'}
                  disabled={busy !== null && busy !== 'refresh'}
                  onPress={() => {
                    setBusy('refresh');
                    void load().finally(() => {
                      if (mounted.current) setBusy(null);
                    });
                  }}
                  accessibilityHint="Reloads shared spaces from your PC"
                />
              </View>
            </>
          )}
        </ScrollView>
      </KeyboardAvoider>
    </SafeAreaView>
  );
}

export default function SpacesScreen() {
  return (
    <RequireSession>
      <SpacesContent />
    </RequireSession>
  );
}
