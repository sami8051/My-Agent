// Alert queue. An alert shown while another activity is on top is lost on
// Android, so alerts wait for the app to be active again and show one at a time.
// The state source and the show function are passed in, so this stays testable.

export interface AlertButton {
  text?: string;
  onPress?: () => void;
  style?: 'default' | 'cancel' | 'destructive';
  isPreferred?: boolean;
}

export interface AlertOptions {
  cancelable?: boolean;
  onDismiss?: () => void;
}

export interface AlertRequest {
  title: string;
  message?: string;
  buttons?: AlertButton[];
  options?: AlertOptions;
}

export interface AlertEnvironment {
  /** True when the app's own activity is in the foreground. */
  isActive: () => boolean;
  /** Calls the listener on each foreground change and returns the remove function. */
  subscribe: (listener: (active: boolean) => void) => () => void;
  /** Shows one alert. The handlers in the request report when it is closed. */
  show: (request: AlertRequest) => void;
}

export type ShowAlert = (
  title: string,
  message?: string,
  buttons?: AlertButton[],
  options?: AlertOptions,
) => void;

export function createAlerter(env: AlertEnvironment): ShowAlert {
  const waiting: AlertRequest[] = [];
  let showing = false;
  let unsubscribe: (() => void) | null = null;

  const stopWaiting = () => {
    if (!unsubscribe) return;
    const remove = unsubscribe;
    unsubscribe = null;
    remove();
  };

  const showNext = () => {
    if (showing) return;
    if (!env.isActive()) {
      if (!unsubscribe) {
        unsubscribe = env.subscribe((active) => {
          if (!active) return;
          stopWaiting();
          showNext();
        });
      }
      return;
    }
    const request = waiting.shift();
    if (!request) return;
    showing = true;
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      showing = false;
      showNext();
    };
    env.show(withClose(request, close));
  };

  return (title, message, buttons, options) => {
    waiting.push({ title, message, buttons, options });
    showNext();
  };
}

/** Wraps the handlers so the dialog closing, by a button or a dismiss, moves the queue on. */
function withClose(request: AlertRequest, close: () => void): AlertRequest {
  const buttons =
    request.buttons && request.buttons.length > 0
      ? request.buttons.map((button) => ({
          ...button,
          onPress: () => {
            try {
              button.onPress?.();
            } finally {
              close();
            }
          },
        }))
      : [{ text: 'OK', onPress: close }];
  const options: AlertOptions = {
    ...request.options,
    onDismiss: () => {
      try {
        request.options?.onDismiss?.();
      } finally {
        close();
      }
    },
  };
  return { title: request.title, message: request.message, buttons, options };
}
