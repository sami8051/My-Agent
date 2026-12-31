// The one helper for light vibrations (TASK-19A 5). All feelings go through
// here, using the pure mapping in feel.ts.

import * as Haptics from 'expo-haptics';
import { hapticFor, type FeelKind } from './feel';

export function feelHaptic(kind: FeelKind): void {
  const style = hapticFor(kind);
  if (style === 'selection') {
    void Haptics.selectionAsync().catch(() => undefined);
  } else if (style === 'light') {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined);
  }
}
