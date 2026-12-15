import { notifications } from '@mantine/notifications';
import { ApiError } from '../api/client';
import type { ValidationIssue } from '../api/types';

/** A message a person can act on, from any thrown error. */
export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'validation_error' && Array.isArray(e.details) && e.details.length) {
      return (e.details as ValidationIssue[]).map((i) => i.message).join(' ');
    }
    return e.message;
  }
  return e instanceof Error ? e.message : 'Something went wrong.';
}

export function notifyError(e: unknown, title = 'That didn’t work') {
  notifications.show({ color: 'brick', title, message: errorMessage(e) });
}

export function notifyDone(message: string) {
  notifications.show({ color: 'reed', message });
}
