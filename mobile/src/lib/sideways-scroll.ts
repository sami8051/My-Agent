// Tracks a touch that began inside content which scrolls sideways (tables,
// code blocks, card rows), so swipe-to-reply leaves that movement to the content.

let sidewaysTouch = false;

export function noteSidewaysTouch(down: boolean): void {
  sidewaysTouch = down;
}

export function isSidewaysTouch(): boolean {
  return sidewaysTouch;
}
