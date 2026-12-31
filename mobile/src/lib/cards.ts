// Every presentation card kind the engine can send, plus a text fallback and
// a spoken form for charts (../nod/src/shared/presentation.ts).

import type { ChartPresentation, FlightsPresentation, Presentation, SeatsPresentation } from '../api/types.ts';

export const CARD_KINDS = [
  'facts',
  'items',
  'compare',
  'schedule',
  'draft',
  'chart',
  'booking',
  'map',
  'diagram',
  'schedule-run',
  'apps',
  'image',
  'pass',
  'bug-report',
  'flights',
  'seats',
] as const;

export type CardKind = (typeof CARD_KINDS)[number];

export function isKnownCardKind(kind: unknown): kind is CardKind {
  return typeof kind === 'string' && (CARD_KINDS as readonly string[]).includes(kind);
}

const SKIP_KEYS = new Set(['version', 'type', 'sources', 'artifactId', 'botId', 'scheduleId', 'draftId']);

function collectText(value: unknown, out: string[], depth: number, key?: string): void {
  if (value === null || value === undefined || depth > 6) return;
  if (typeof value === 'string') {
    const text = value.trim();
    if (text && !/^https?:\/\//i.test(text)) out.push(text);
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    out.push(String(value));
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectText(entry, out, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [entryKey, entry] of Object.entries(value as Record<string, unknown>)) {
      if (SKIP_KEYS.has(entryKey)) continue;
      collectText(entry, out, depth + 1, key ? `${key}.${entryKey}` : entryKey);
    }
  }
}

/** Plain text for an unknown card kind: title and all readable fields, never empty. */
export function fallbackCardText(presentation: Presentation): string {
  const out: string[] = [];
  collectText(presentation, out, 0);
  const unique: string[] = [];
  for (const line of out) {
    if (!unique.includes(line)) unique.push(line);
  }
  return unique.join('\n').trim() || 'Card';
}

/** Spoken form of a chart for TalkBack: title, series, every label and value. */
export function chartTextForm(chart: ChartPresentation): string {
  const lines: string[] = [chart.title];
  if (chart.caption) lines.push(chart.caption);
  for (const series of chart.series ?? []) {
    const points = (series.points ?? [])
      .map((point) => `${point.label}: ${point.value}${chart.unit ? ` ${chart.unit}` : ''}`)
      .join(', ');
    lines.push(`${series.label}: ${points}`);
  }
  const note = (chart as unknown as { note?: unknown }).note;
  if (typeof note === 'string' && note) lines.push(note);
  return lines.join('. ').trim();
}

const FLIGHT_STATUS: Record<string, string> = {
  booked: 'Booked',
  option: 'Option',
  unknown: 'Status unknown',
};

/** Plain text form of a flights card for TalkBack and the card body fallback. */
export function flightsCardText(flights: FlightsPresentation): string {
  const lines: string[] = [flights.title];
  if (flights.caption) lines.push(flights.caption);
  for (const option of flights.options ?? []) {
    const head = [option.label, option.status ? FLIGHT_STATUS[option.status] : '', option.price, option.bookingReference]
      .filter(Boolean)
      .join(', ');
    if (head) lines.push(head);
    for (const journey of option.journeys ?? []) {
      const parts: string[] = [journey.label];
      if (journey.duration) parts.push(journey.duration);
      for (const segment of journey.segments ?? []) {
        const flight = [segment.airline, segment.flightNumber].filter(Boolean).join(' ');
        const dep = [segment.departure?.airport, segment.departure?.time, segment.departure?.date].filter(Boolean).join(' ');
        const arr = [segment.arrival?.airport, segment.arrival?.time].filter(Boolean).join(' ');
        parts.push(`${flight}: ${dep} to ${arr}`.trim());
        if (segment.cabin) parts.push(segment.cabin);
      }
      lines.push(parts.join('. '));
    }
    if (option.baggage) lines.push(option.baggage);
  }
  return lines.filter(Boolean).join('. ').trim();
}

/** Plain text form of a seat map for TalkBack. */
export function seatsCardText(seats: SeatsPresentation): string {
  const lines: string[] = [seats.title];
  if (seats.caption) lines.push(seats.caption);
  if (seats.aircraft) lines.push(seats.aircraft);
  if (seats.flight) lines.push(seats.flight);
  if (seats.coverage?.description) lines.push(seats.coverage.description);
  for (const section of seats.sections ?? []) {
    const free: string[] = [];
    let total = 0;
    for (const row of section.rows ?? []) {
      for (const group of row.groups ?? []) {
        for (const seat of group) {
          if (!seat) continue;
          total += 1;
          if (seat.status === 'available') free.push(seat.label);
        }
      }
    }
    lines.push(`${section.name}${section.deck ? ` (${section.deck})` : ''}: ${free.length} of ${total} seats free${free.length ? `: ${free.slice(0, 12).join(', ')}` : ''}`);
  }
  if (seats.recommended) lines.push(`Recommended seat: ${seats.recommended.seatLabel}`);
  return lines.filter(Boolean).join('. ').trim();
}
