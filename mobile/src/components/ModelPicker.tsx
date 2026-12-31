import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, SectionList, Text, View } from 'react-native';
import { Check } from 'lucide-react-native';
import type { ModelChoice, ModelsResponse, ModelSelection } from '../api/types';
import { defaultEffort } from '../api/client';
import { useTheme } from '../theme/ThemeProvider';
import { fonts, hairline, spacing, type as typeScale } from '../theme/tokens';
import { formatContext, formatModelPrice } from '../lib/format';
import { titleCase } from '../lib/format';
import { ChoiceChip, EmptyState, Secondary, SearchField } from './ui';

export const effortLabels: Record<string, string> = {
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
};

export function modelPricingAvailable(choice: ModelChoice): boolean {
  return Boolean(choice.pricing || choice.ownerPricing);
}

export function modelMeta(choice: ModelChoice): string {
  return [
    formatContext(choice.contextWindow),
    modelPricingAvailable(choice) ? formatModelPrice(choice) : 'Price unknown',
    choice.images ? 'Sees pictures' : null,
    choice.audio ? 'Voice' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Search and model rows shared by the Model screen, chat settings and New chat. */
export function ModelPicker({
  models,
  selected,
  onSelect,
  savingKey = null,
  disabled = false,
  listRef,
  listHeader,
  listFooter,
  listEmpty,
  refreshControl,
  contentContainerStyle,
  renderConnectionExtra,
}: {
  models: ModelsResponse;
  selected: ModelSelection | null;
  onSelect: (selection: ModelSelection) => void;
  savingKey?: string | null;
  disabled?: boolean;
  listRef?: React.Ref<any>;
  listHeader?: React.ReactElement | null;
  listFooter?: React.ReactElement | null;
  listEmpty?: React.ReactElement;
  refreshControl?: React.ReactElement;
  contentContainerStyle?: object;
  renderConnectionExtra?: (connection: ModelsResponse['connections'][number]) => React.ReactNode;
}) {
  const { colors } = useTheme();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const visibleConnections = useMemo(() => {
    const connections = models.connections;
    if (!needle) return connections;
    return connections
      .map((connection) => {
        const connectionMatches = `${connection.label} ${connection.provider}`.toLowerCase().includes(needle);
        return {
          ...connection,
          models: connectionMatches
            ? connection.models
            : connection.models.filter((model) => `${model.name} ${model.id}`.toLowerCase().includes(needle)),
        };
      })
      .filter((connection) => connection.models.length > 0);
  }, [models, needle]);
  const visibleModelCount = visibleConnections.reduce((count, connection) => count + connection.models.length, 0);
  const sections = useMemo(
    () => visibleConnections.map((connection) => ({ key: connection.id, connection, data: connection.models })),
    [visibleConnections],
  );

  const empty =
    listEmpty ??
    (models.connections.length === 0 ? (
      <EmptyState
        title="No model is connected"
        body="Connect a model in My Agent on your PC, or sign in with OpenRouter here. Then come back and refresh."
      />
    ) : (
      <EmptyState
        title="No models match"
        body="Try a shorter search, or clear it to see every model."
        actionLabel="Clear search"
        onAction={() => setQuery('')}
      />
    ));

  const searchHeader = (
    <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm }}>
      <SearchField
        value={query}
        onChangeText={setQuery}
        placeholder="Search models"
        accessibilityLabel="Search models"
      />
      {needle ? (
        <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>
          {visibleModelCount} {visibleModelCount === 1 ? 'model matches' : 'models match'}
        </Text>
      ) : null}
    </View>
  );

  return (
    <SectionList
      ref={listRef}
      sections={sections}
      keyExtractor={(model, index) => `${index}:${model.id}`}
      stickySectionHeadersEnabled={false}
      keyboardShouldPersistTaps="handled"
      initialNumToRender={12}
      maxToRenderPerBatch={12}
      windowSize={9}
      removeClippedSubviews
      ListHeaderComponent={
        <>
          {listHeader}
          {searchHeader}
        </>
      }
      ListFooterComponent={listFooter ?? undefined}
      ListEmptyComponent={empty}
      contentContainerStyle={[{ paddingBottom: spacing.xxl }, contentContainerStyle]}
      refreshControl={refreshControl}
      renderSectionHeader={({ section }) => {
        const connection = section.connection;
        const connected = connection.status === 'connected';
        return (
          <View style={{ paddingHorizontal: spacing.lg, paddingTop: spacing.lg, paddingBottom: spacing.xs, gap: 2 }}>
            <Text style={{ ...typeScale.heading, color: colors.ink, fontFamily: fonts.semibold }}>{connection.label}</Text>
            <Secondary>
              {[
                titleCase(connection.provider),
                connection.method === 'api_key' ? 'API key' : connection.method === 'subscription' ? 'Subscription' : 'Sign-in',
                connected ? 'Connected' : connection.status === 'loading' ? 'Loading' : 'Sign in again',
              ].join(' · ')}
              {connection.keyEnding ? ` · Key ending ${connection.keyEnding}` : ''}
            </Secondary>
            {connection.issue ? (
              <Text style={{ ...typeScale.caption, color: colors.attention }}>{connection.issue.reason}</Text>
            ) : null}
            {renderConnectionExtra?.(connection)}
          </View>
        );
      }}
      renderItem={({ item: model, section }) => {
        const connection = section.connection;
        const connected = connection.status === 'connected';
        const isSelected = selected?.connectionId === connection.id && selected?.modelId === model.id;
        const saving = savingKey === `${connection.id}:${model.id}:${defaultEffort(model.efforts)}`;
        const meta = modelMeta(model);
        return (
          <View style={{ borderTopWidth: hairline, borderColor: colors.line }}>
            <Pressable
              disabled={!connected || disabled || Boolean(savingKey)}
              accessibilityRole="button"
              accessibilityState={{ selected: isSelected, disabled: !connected || disabled }}
              accessibilityLabel={`${model.name}. ${meta}. ${isSelected ? 'Chosen.' : connected ? 'Tap to choose.' : 'Not available until this connection signs in again.'}`}
              onPress={() => {
                if (!connected || disabled || isSelected) return;
                onSelect({ connectionId: connection.id, modelId: model.id, effort: defaultEffort(model.efforts) });
              }}
              style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: spacing.md,
                minHeight: 64,
                paddingHorizontal: spacing.lg,
                paddingVertical: spacing.sm,
                opacity: !connected ? 0.55 : pressed ? 0.65 : 1,
              })}
            >
              <View style={{ flex: 1, gap: 2 }}>
                <Text style={{ ...typeScale.message, color: colors.ink, fontFamily: isSelected ? fonts.semibold : fonts.medium }}>
                  {model.name}
                </Text>
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>{meta}</Text>
              </View>
              {saving ? (
                <ActivityIndicator color={colors.accent} accessibilityLabel={`Saving ${model.name}`} />
              ) : isSelected ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Check size={22} color={colors.accent} strokeWidth={1.75} />
                  <Text style={{ ...typeScale.caption, color: colors.accent }}>Chosen</Text>
                </View>
              ) : null}
            </Pressable>
            {isSelected && selected && model.efforts.length > 0 ? (
              <View style={{ paddingHorizontal: spacing.lg, paddingBottom: spacing.sm, gap: spacing.xs }}>
                <Text style={{ ...typeScale.caption, color: colors.inkMuted }}>How hard it thinks</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
                  {model.efforts.map((effort) => (
                    <ChoiceChip
                      key={effort}
                      label={effortLabels[effort] ?? titleCase(effort)}
                      selected={selected.effort === effort}
                      onPress={() => {
                        if (disabled || selected.effort === effort) return;
                        onSelect({ ...selected, effort });
                      }}
                    />
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        );
      }}
    />
  );
}
