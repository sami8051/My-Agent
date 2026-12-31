// Layout of the long press menu: reactions above the held message, the menu
// below it, and the message stays visible between them. With too little room
// the message moves so that both bars stay fully on the screen and never cover
// each other. A long message is not moved: its upper part is shown, cut off
// with a soft edge, with both bars fully on the screen (TASK-17C A4, TASK-17E 1).

export type MessageMenuAlign = 'left' | 'right';

export interface MessageMenuInput {
  /** Page Y of the message top. */
  messageTop: number;
  messageHeight: number;
  windowHeight: number;
  /** Window width, for the menu box and its side. Default 400. */
  windowWidth?: number;
  /** Align the menu to this side of the message (owner messages: right). */
  align?: MessageMenuAlign;
  reactionsHeight: number;
  menuHeight: number;
  /** Height of the open keyboard; the bars stay above it. */
  keyboardHeight?: number;
  /** Small gap between the bars and the message. */
  gap?: number;
  /** Space kept free at the top, bottom and side edges. */
  margin?: number;
  /** Top safe area: status bar plus camera hole. Both bars stay below it. */
  safeTop?: number;
}

export interface MessageMenuPlan {
  reactionsTop: number;
  menuTop: number;
  /** Move the message by this many dp so that it sits between the bars. */
  messageShift: number;
  /** True when only the upper part of a long message is shown. */
  clipped: boolean;
  /** Height of the message copy shown (smaller than messageHeight when clipped). */
  visibleHeight: number;
  /** Left edge of the menu in window coordinates. */
  menuLeft: number;
  /** Real width of the menu, at least about 220 dp when the screen allows. */
  menuWidth: number;
}

const DEFAULT_GAP = 8;
const DEFAULT_MARGIN = 12;
const DEFAULT_WINDOW_WIDTH = 400;
const MENU_MIN_WIDTH = 220;
const MENU_MAX_WIDTH = 280;
/** A message higher than this share of the usable screen is clipped, not moved. */
const LONG_MESSAGE_SHARE = 0.4;

export function planMessageMenu(input: MessageMenuInput): MessageMenuPlan {
  const gap = input.gap ?? DEFAULT_GAP;
  const margin = input.margin ?? DEFAULT_MARGIN;
  const windowWidth = input.windowWidth ?? DEFAULT_WINDOW_WIDTH;
  const keyboardHeight = Math.max(0, input.keyboardHeight ?? 0);
  const screenHeight = Math.max(0, input.windowHeight - keyboardHeight);
  const minTop = Math.max(margin, Math.max(0, input.safeTop ?? 0));
  const maxBottom = Math.max(minTop, screenHeight - margin);
  const messageTop = Math.max(0, input.messageTop);
  const messageHeight = Math.max(0, input.messageHeight);

  // Real menu width: a share of the screen, kept between 220 and 280 dp.
  const desiredWidth = Math.round(windowWidth * 0.78);
  const menuWidth = Math.max(0, Math.min(Math.min(MENU_MAX_WIDTH, Math.max(MENU_MIN_WIDTH, desiredWidth)), windowWidth - margin * 2));
  const menuLeft =
    input.align === 'right' ? Math.max(margin, windowWidth - margin - menuWidth) : margin;

  const maxVisibleBase = Math.floor(Math.max(0, maxBottom - minTop) * LONG_MESSAGE_SHARE);
  const long = maxVisibleBase > 0 && messageHeight > maxVisibleBase;

  if (long) {
    // Do not move the message: show its upper part, cut off with a soft edge.
    const fixed = input.reactionsHeight + gap + gap + input.menuHeight;
    let visibleHeight = Math.min(maxVisibleBase, Math.max(0, maxBottom - minTop - fixed));
    let reactionsTop = messageTop - gap - input.reactionsHeight;
    let visibleTop = messageTop;
    if (reactionsTop < minTop) {
      reactionsTop = minTop;
      visibleTop = Math.max(messageTop, reactionsTop + input.reactionsHeight + gap);
    }
    let menuTop = visibleTop + visibleHeight + gap;
    if (menuTop + input.menuHeight > maxBottom) {
      visibleHeight = Math.max(0, maxBottom - input.menuHeight - gap - visibleTop);
      menuTop = visibleTop + visibleHeight + gap;
    }
    if (menuTop + input.menuHeight > maxBottom) {
      // Still too tight (tiny screen): stack from the top.
      visibleHeight = Math.max(0, maxBottom - minTop - fixed);
      reactionsTop = minTop;
      visibleTop = reactionsTop + input.reactionsHeight + gap;
      menuTop = visibleTop + visibleHeight + gap;
    }
    return {
      reactionsTop,
      menuTop,
      messageShift: visibleTop - messageTop,
      clipped: true,
      visibleHeight,
      menuLeft,
      menuWidth,
    };
  }

  let shift = 0;
  // Not enough room above: move the message down.
  const wantedReactionsTop = messageTop - gap - input.reactionsHeight;
  if (wantedReactionsTop < minTop) shift += minTop - wantedReactionsTop;

  // Not enough room below: move the message up while the reactions still fit.
  let menuTop = messageTop + messageHeight + gap + shift;
  if (menuTop + input.menuHeight > maxBottom) {
    const needed = menuTop + input.menuHeight - maxBottom;
    const allowedUp = Math.max(0, messageTop + shift - (minTop + input.reactionsHeight + gap));
    shift -= Math.min(needed, allowedUp);
  }

  let reactionsTop = messageTop + shift - gap - input.reactionsHeight;
  menuTop = messageTop + messageHeight + gap + shift;

  // Never let the bars leave the screen or cover each other.
  if (reactionsTop < minTop) reactionsTop = minTop;
  if (menuTop + input.menuHeight > maxBottom) {
    menuTop = Math.max(reactionsTop + input.reactionsHeight, maxBottom - input.menuHeight);
  }
  if (menuTop < reactionsTop + input.reactionsHeight) {
    menuTop = reactionsTop + input.reactionsHeight;
  }
  if (menuTop + input.menuHeight > maxBottom) {
    menuTop = Math.max(minTop, maxBottom - input.menuHeight);
    reactionsTop = Math.min(reactionsTop, menuTop - input.reactionsHeight);
    if (reactionsTop < minTop) reactionsTop = minTop;
  }

  return {
    reactionsTop,
    menuTop,
    messageShift: shift,
    clipped: false,
    visibleHeight: messageHeight,
    menuLeft,
    menuWidth,
  };
}

/** Opacities of the soft cut strips, from the top (clear) to the bottom (page colour). */
export function softCutOpacities(steps = 8): number[] {
  const count = Math.max(1, Math.floor(steps));
  return Array.from({ length: count }, (_, index) => (index + 1) / count);
}
