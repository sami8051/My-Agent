// Plain-language text for trust entries and approval reasons.
// Ported from reference/nod/trust.ts (Apache 2.0, Nod).

import type { AskReason, TrustAction, TrustBecause } from '../api/types';

export function actionText(action: Pick<TrustAction, 'label' | 'target'>): string {
  return action.target ? `${action.label} · ${action.target}` : action.label;
}

export function becauseText(reason: TrustBecause): string {
  if (reason.kind === 'approved') return 'You approved it';
  if (reason.kind === 'scheduleApproval') return 'You approved this schedule';
  if (reason.kind === 'message' && reason.whole) return 'You asked for it';
  const quote = `“${reason.text}”`;
  if (reason.kind === 'message') return `You said ${quote}`;
  if (reason.kind === 'schedule') return `Your schedule says ${quote}`;
  if (reason.kind === 'standing') return `Your standing instruction says ${quote}`;
  return `Your rule says ${quote}`;
}

export function askReasonText(reason: AskReason | undefined): string {
  switch (reason) {
    case 'unrequested':
      return 'My Agent was not asked to do this.';
    case 'rule':
      return 'Your rule asks My Agent to confirm this first.';
    case 'background':
      return 'This runs in the background.';
    case 'schedule':
      return 'Your schedule needs this approval.';
    case 'check_failed':
      return 'A safety check did not pass.';
    case 'answer_rejected':
      return 'The answer was not accepted.';
    default:
      return 'My Agent needs your decision before it continues.';
  }
}

export function trustSourceLabel(source: string): string {
  switch (source) {
    case 'chat':
      return 'Chat';
    case 'task':
      return 'Goal';
    case 'started':
      return 'Started';
    case 'schedule':
      return 'Scheduled';
    case 'event':
      return 'Event';
    case 'check':
      return 'Check';
    case 'resume':
      return 'Resumed';
    default:
      return source;
  }
}

export function trustCheckText(check: TrustCheck | undefined): string {
  if (!check) return '';
  if ('rejection' in check) return `Not allowed: ${check.rejection.replaceAll('_', ' ')}`;
  const parts = [check.errorClass];
  if (check.status) parts.push(`HTTP ${check.status}`);
  if (check.code) parts.push(check.code.replaceAll('_', ' '));
  return parts.join(' · ');
}

import type { TrustCheck } from '../api/types';
