import { Alert, Badge, Button, Group, Pagination, Stack, Text, Title, Tooltip } from '@mantine/core';
import { IconAlertTriangle } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { CLAIM_STATE_LABELS, type ClaimState, type Priority, type ProcessingStatus } from '../api/types';
import { errorMessage } from '../lib/errors';
import { formatDateTime, formatDateTimeWithZone, formatMoney, formatNumber, relativeTime } from '../lib/format';
import { useSession } from '../lib/session';

const STATE_COLOR: Record<ClaimState, string> = {
  reported: 'gray',
  in_assessment: 'heron',
  information_requested: 'amber',
  denied: 'brick',
  approved: 'reed',
  partly_paid: 'reed',
  settled: 'reed',
};

export function StateBadge({ state }: { state: ClaimState }) {
  return (
    <Badge color={STATE_COLOR[state]} variant={state === 'settled' || state === 'denied' ? 'filled' : 'light'}>
      {CLAIM_STATE_LABELS[state]}
    </Badge>
  );
}

const PRIORITY_COLOR: Record<Priority, string> = { Low: 'gray', Normal: 'heron', High: 'amber', Urgent: 'brick' };

export function PriorityBadge({ priority }: { priority: Priority | null }) {
  if (!priority) return <Text c="dimmed" size="sm">—</Text>;
  return (
    <Badge color={PRIORITY_COLOR[priority]} variant={priority === 'Urgent' ? 'filled' : 'light'}>
      {priority}
    </Badge>
  );
}

export function ProcessingBadge({ status }: { status: ProcessingStatus }) {
  const map: Record<ProcessingStatus, [string, string]> = {
    pending: ['gray', 'Waiting to be read'],
    processing: ['heron', 'Reading form'],
    completed: ['reed', 'Form read'],
    failed: ['brick', 'Couldn’t read form'],
  };
  const [color, label] = map[status];
  return <Badge color={color} variant="dot">{label}</Badge>;
}

/** The acknowledgement deadline, with overdue / due-soon emphasis while the claim is still Reported. */
export function Deadline({ at, state, now }: { at: string; state: ClaimState; now: number }) {
  const { tz } = useSession();
  const t = new Date(at).getTime();
  const open = state === 'reported';
  const overdue = open && now > t;
  const soon = open && !overdue && t - now < 24 * 3_600_000;
  return (
    <Tooltip label={formatDateTimeWithZone(at, tz)} openDelay={300}>
      <Group gap="2px 6px" wrap="wrap">
        <Text size="sm" className="num" c={overdue ? 'brick.8' : soon ? 'amber.8' : open ? undefined : 'dimmed'} fw={overdue ? 650 : undefined}>
          {formatDateTime(at, tz)}
        </Text>
        {overdue && <Badge color="brick" variant="filled" size="sm">Overdue</Badge>}
        {soon && <Badge color="amber" size="sm">Due {relativeTime(at, now)}</Badge>}
      </Group>
    </Tooltip>
  );
}

export function Money({ value }: { value: string | number | null | undefined }) {
  const { currency } = useSession();
  return <span className="num">{formatMoney(value, currency)}</span>;
}

export function When({ at, withZone }: { at: string | null | undefined; withZone?: boolean }) {
  const { tz } = useSession();
  if (!at) return <span>—</span>;
  return (
    <Tooltip label={formatDateTimeWithZone(at, tz)} openDelay={300} disabled={withZone}>
      <span className="num">{withZone ? formatDateTimeWithZone(at, tz) : formatDateTime(at, tz)}</span>
    </Tooltip>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="page-header">
      <Stack gap={4} className="page-header-text">
        <Title order={2} fz={{ base: 24, sm: 28 }} lh={1.2}>{title}</Title>
        {description && <Text c="dimmed" size="sm" maw={720}>{description}</Text>}
      </Stack>
      {actions && <Group gap="sm" className="page-header-actions">{actions}</Group>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <Alert color="brick" icon={<IconAlertTriangle size={18} />} title="Couldn’t load this">
      <Stack gap="xs" align="flex-start">
        <Text size="sm">{errorMessage(error)}</Text>
        {onRetry && <Button size="xs" variant="light" color="brick" onClick={onRetry}>Try again</Button>}
      </Stack>
    </Alert>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return (
    <Text c="dimmed" size="sm" py="lg" ta="center">
      {children}
    </Text>
  );
}

export function Pager({ page, pageSize, total, onChange }: { page: number; pageSize: number; total: number; onChange: (p: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <Group justify="space-between" mt="sm" gap="xs" wrap="wrap">
      <Text size="sm" c="dimmed" className="num">
        {total === 0 ? 'No results' : `${formatNumber(from)}–${formatNumber(to)} of ${formatNumber(total)}`}
      </Text>
      {pages > 1 && <Pagination size="sm" total={pages} value={page} onChange={onChange} siblings={1} boundaries={1} getControlProps={(c) => ({ 'aria-label': c === 'previous' ? 'Previous page' : c === 'next' ? 'Next page' : undefined })} />}
    </Group>
  );
}

/** Confidence 0–1 shown as a small labelled meter, so a doubtful value stands out for checking. */
export function Confidence({ value }: { value: number | undefined }) {
  if (value === undefined) return null;
  const pct = Math.round(value * 100);
  const color = value >= 0.8 ? 'reed' : value >= 0.5 ? 'amber' : 'brick';
  const label = value >= 0.8 ? 'Confident' : value >= 0.5 ? 'Check this' : value > 0 ? 'Unsure' : 'Not found';
  return (
    <Tooltip label={`Read with ${pct}% confidence`} openDelay={200}>
      <Badge size="xs" color={color} variant="light" className="num">
        {label} {pct}%
      </Badge>
    </Tooltip>
  );
}
