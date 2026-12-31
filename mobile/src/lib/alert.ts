// Shared alert with the same arguments as Alert.alert, shown by our own AppDialog.
// Shows at once when the app is active, otherwise waits until it is active again
// and then shows waiting alerts in order, one at a time.

import { AppState } from 'react-native';
import { createAlerter, type AlertButton, type AlertOptions } from './alert-queue';
import { showAppDialog } from './dialog-store';

const show = createAlerter({
  isActive: () => AppState.currentState === 'active',
  subscribe: (listener) => {
    const subscription = AppState.addEventListener('change', (state) => {
      listener(state === 'active');
    });
    return () => subscription.remove();
  },
  show: (request) => {
    showAppDialog(request);
  },
});

export function alert(
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions,
): void {
  show(title, message, buttons, options);
}
