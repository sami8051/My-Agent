/**
 * Pure rule for the rectangle of a My apps view inside the window.
 * All values are window device-independent pixels (whole numbers).
 * The view must stay inside the window and must never cover the side menu,
 * the app view bar or the window buttons.
 * Rounding at the right or the lower edge is clamped, not refused: one pixel
 * by default, and `edge` pixels when the page rounds at a zoom factor.
 * @param {{
 *   rect: { x: number, y: number, width: number, height: number },
 *   windowWidth: number,
 *   windowHeight: number,
 *   sidebarRight?: number,
 *   barBottom?: number,
 *   controlsWidth?: number,
 *   controlsHeight?: number,
 *   edge?: number,
 * }} input
 */
export function checkAppViewRect(input) {
  const rect = input && input.rect;
  if (!rect || typeof rect !== 'object') return { ok: false, reason: 'rect' };
  const values = [rect.x, rect.y, rect.width, rect.height];
  if (!values.every((value) => typeof value === 'number' && Number.isInteger(value))) {
    return { ok: false, reason: 'whole' };
  }
  if (rect.width < 1 || rect.height < 1) return { ok: false, reason: 'size' };
  const windowWidth = Math.floor(Number(input.windowWidth) || 0);
  const windowHeight = Math.floor(Number(input.windowHeight) || 0);
  const edge = Math.max(1, Math.floor(Number(input.edge) || 1));
  let width = rect.width;
  let height = rect.height;
  if (
    rect.x >= 0 &&
    rect.x < windowWidth &&
    rect.x + width > windowWidth &&
    rect.x + width <= windowWidth + edge
  ) {
    width = windowWidth - rect.x;
  }
  if (
    rect.y >= 0 &&
    rect.y < windowHeight &&
    rect.y + height > windowHeight &&
    rect.y + height <= windowHeight + edge
  ) {
    height = windowHeight - rect.y;
  }
  const bounds = { x: rect.x, y: rect.y, width, height };
  if (width < 1 || height < 1) return { ok: false, reason: 'size' };
  if (bounds.x < 0 || bounds.y < 0 || bounds.x + width > windowWidth || bounds.y + height > windowHeight) {
    return { ok: false, reason: 'outside' };
  }
  const sidebarRight = Math.max(0, Math.ceil(Number(input.sidebarRight) || 0));
  if (bounds.x < sidebarRight) return { ok: false, reason: 'sidebar' };
  const barBottom = Math.max(0, Math.ceil(Number(input.barBottom) || 0));
  if (bounds.y < barBottom) return { ok: false, reason: 'bar' };
  const controlsWidth = Math.max(0, Math.ceil(Number(input.controlsWidth) || 0));
  const controlsHeight = Math.max(0, Math.ceil(Number(input.controlsHeight) || 0));
  if (controlsWidth > 0 && controlsHeight > 0 && bounds.y < controlsHeight && bounds.x + width > windowWidth - controlsWidth) {
    return { ok: false, reason: 'controls' };
  }
  return { ok: true, bounds };
}

/**
 * Round a page rectangle once, in the window after the zoom factor is applied.
 * The page sends its measured values without rounding, so both sides use one
 * rounding.
 * @param {{ x: number, y: number, width: number, height: number }} rect
 * @param {number} [zoom]
 */
export function roundAppViewRect(rect, zoom = 1) {
  const factor = Number(zoom) > 0 ? Number(zoom) : 1;
  const value = (number) => Math.round((Number(number) || 0) * factor);
  return {
    x: value(rect && rect.x),
    y: value(rect && rect.y),
    width: value(rect && rect.width),
    height: value(rect && rect.height),
  };
}

/**
 * Round a measured page margin once, in the window after the zoom factor is applied.
 * @param {number} value
 * @param {number} [zoom]
 */
export function roundAppViewArea(value, zoom = 1) {
  const factor = Number(zoom) > 0 ? Number(zoom) : 1;
  return Math.round((Number(value) || 0) * factor);
}

export default { checkAppViewRect, roundAppViewRect, roundAppViewArea };
