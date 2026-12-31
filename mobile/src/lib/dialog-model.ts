// What our own dialog shows for an alert request: side-by-side buttons, the
// danger style for deleting, focus on Cancel and Back = Cancel.

import type { AlertButton } from './alert-queue.ts';

export interface DialogButtonView {
  index: number;
  label: string;
  style: 'default' | 'cancel' | 'destructive';
  danger: boolean;
  isCancel: boolean;
  focus: boolean;
}

export function dialogButtons(buttons?: AlertButton[]): DialogButtonView[] {
  const list =
    buttons && buttons.length > 0
      ? buttons
      : [{ text: 'OK', style: 'default' as const }];
  const cancelIndex = list.findIndex((button) => button.style === 'cancel');
  const focusIndex = cancelIndex !== -1 ? cancelIndex : 0;
  return list.map((button, index) => {
    const style = button.style ?? 'default';
    return {
      index,
      label: button.text ?? 'OK',
      style,
      danger: style === 'destructive',
      isCancel: style === 'cancel',
      focus: index === focusIndex,
    };
  });
}

/** The button that gets accessibility focus when the dialog opens. */
export function focusButtonIndex(buttons: DialogButtonView[]): number {
  const index = buttons.findIndex((button) => button.focus);
  return index === -1 ? 0 : index;
}

/** The button Back runs; -1 means Back dismisses the dialog. */
export function backButtonIndex(buttons: DialogButtonView[]): number {
  return buttons.findIndex((button) => button.isCancel);
}
