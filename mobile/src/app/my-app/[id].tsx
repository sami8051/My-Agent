import React from 'react';
import { useLocalSearchParams } from 'expo-router';

import { RequireSession } from '../../components/TabScreen';
import { MyAppPage } from '../../components/MyAppPage';

/** A My app opened from the list or a reminder: a sub-page that slides in. */
export default function MyAppScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const appId = typeof params.id === 'string' ? params.id : Array.isArray(params.id) ? (params.id[0] ?? '') : '';
  return (
    <RequireSession>
      <MyAppPage appId={appId} />
    </RequireSession>
  );
}
