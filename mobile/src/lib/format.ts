// Formatting helpers: time, bytes, cost, context size and model prices.

export function parseTime(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatClock(value: string | number | null | undefined): string {
  const date = typeof value === 'number' ? new Date(value) : new Date(value ?? NaN);
  if (Number.isNaN(date.getTime())) return '';
  const minutes = String(date.getMinutes()).padStart(2, '0');
  return `${date.getHours()}:${minutes}`;
}

export function formatDate(value: string | number | null | undefined): string {
  const date = typeof value === 'number' ? new Date(value) : new Date(value ?? NaN);
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}`;
}

export function formatDateTime(value: string | number | null | undefined): string {
  const date = typeof value === 'number' ? new Date(value) : new Date(value ?? NaN);
  if (Number.isNaN(date.getTime())) return '';
  return `${formatDate(date.getTime())} · ${formatClock(date.getTime())}`;
}

/** Short relative time such as "Just now", "5 min ago", "2 h ago", "Yesterday". */
export function formatRelative(value: string | number | null | undefined, now = Date.now()): string {
  const time = typeof value === 'number' ? value : parseTime(value ?? undefined);
  if (time === null) return '';
  const diff = now - time;
  if (diff < 60_000 && diff > -60_000) return 'Just now';
  if (diff < 0) return formatDateTime(time);
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  return formatDate(time);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function formatUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  if (value === 0) return '$0';
  if (value < 0.01) return `$${value.toFixed(4)}`;
  if (value < 10) return `$${value.toFixed(2)}`;
  return `$${value.toFixed(2)}`;
}

/** Context window, e.g. 128K, 1M. */
export function formatContext(tokens: number | null | undefined): string {
  if (!tokens || !Number.isFinite(tokens)) return '';
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M context`;
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}K context`;
  return `${tokens} context`;
}

/** Price per million tokens from a ModelChoice. */
export function formatModelPrice(choice: {
  pricing?: { input: number; output: number } | 'variable';
  ownerPricing?: 'free' | { input: number; output: number };
}): string {
  if (choice.ownerPricing === 'free') return 'Free';
  if (choice.ownerPricing && typeof choice.ownerPricing === 'object') {
    return `$${formatRate(choice.ownerPricing.input)} in · $${formatRate(choice.ownerPricing.output)} out`;
  }
  if (!choice.pricing || choice.pricing === 'variable') return 'Price varies';
  return `$${formatRate(choice.pricing.input)} in · $${formatRate(choice.pricing.output)} out`;
}

function formatRate(value: number): string {
  if (!Number.isFinite(value)) return '0';
  if (value === 0) return '0';
  if (value >= 1) return value.toFixed(2).replace(/\.00$/, '');
  if (value >= 0.01) return value.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
  return value.toPrecision(2);
}

export function modelPricingAvailable(choice: { pricing?: unknown; ownerPricing?: unknown }): boolean {
  return Boolean(choice.pricing || choice.ownerPricing);
}

/** Duration for a recording timer: mm:ss. */
export function formatTimer(milliseconds: number): string {
  const total = Math.max(0, Math.floor(milliseconds / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
}

export function titleCase(value: string): string {
  if (!value) return value;
  return `${value[0]?.toUpperCase() ?? ''}${value.slice(1)}`;
}
