// Short message that needs no tap: Android toast, our own dialog on other platforms.

import { Platform, ToastAndroid } from 'react-native';
import { alert } from './alert';

export function toast(message: string): void {
  if (Platform.OS === 'android' && typeof ToastAndroid?.show === 'function') {
    ToastAndroid.show(message, ToastAndroid.SHORT);
    return;
  }
  alert(message);
}
