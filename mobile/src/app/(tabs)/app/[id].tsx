import React from 'react';
import { useLocalSearchParams } from 'expo-router';

import { RequireSession } from '../../../components/TabScreen';
import { MyAppPage } from '../../../components/MyAppPage';

/** A My app that stands in the bottom menu: its content changes above the standing bar. */
export default function MenuAppScreen() {
  const params = useLocalSearchParams<{ id?: string }>();
  const appId = typeof params.id === 'string' ? params.id : Array.isArray(params.id) ? (params.id[0] ?? '') : '';
  return (
    <RequireSession>
      <MyAppPage appId={appId} inMenu />
    </RequireSession>
  );
}
