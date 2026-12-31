import React from 'react';
import { Redirect } from 'expo-router';

/** The My apps page is gone: old links open the Library on the Apps segment. */
export default function MyAppsScreen() {
  return <Redirect href={{ pathname: '/library', params: { segment: 'apps' } }} />;
}
