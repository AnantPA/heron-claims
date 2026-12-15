import { Alert, Anchor, Avatar, Badge, Box, Button, Card, Grid, Group, Loader, Modal, Stack, Tabs, Text, Title, Tooltip } from '@mantine/core';
import { IconArrowLeft, IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, ApiError, isConflict } from '../../api/client';
import type { ClaimDetail, ClaimState, PresenceEvent, PresenceViewer } from '../../api/types';
import { Deadline, ErrorState, Money, PriorityBadge, StateBadge, When } from '../../components/common';
import { notifyDone, notifyError } from '../../lib/errors';
import { getSocket, useSocketEvent } from '../../lib/realtime';
import { ROLE_LABEL, useSession } from '../../lib/session';
import { useNow } from '../../lib/useNow';
import { ApprovalPanel } from './ApprovalPanel';
import { CommentsPanel } from './CommentsPanel';
import { ClaimContext, type ClaimCtx } from './context';
import { HistoryPanel } from './HistoryPanel';
import { PaymentsPanel } from './PaymentsPanel';
import { QaPanel } from './QaPanel';
import { ValuesPanel } from './ValuesPanel';

/**
 * One fresh page per claim. Going from one claim straight to another (back/forward, links) would
 * otherwise reuse the same components, so an open form could keep the previous claim's values and
 * save them onto this one, and presence or conflict details could belong to the wrong claim.
 */
export function ClaimPage() {
  const { id } = useParams();
  return <ClaimView key={id} id={Number(id)} />;
}

function ClaimView({ id }: { id: number }) {
  const qc = useQueryClient();
  const { user } = useSession();
  const key = useMemo(() => ['claim', id] as const, [id]);
  const query = useQuery({ queryKey: key, queryFn: () => api<ClaimDetail>(`/claims/${id}`), retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2 });

  const [viewers, setViewers] = useState<PresenceViewer[]>([]);
  const [conflict, setConflict] = useState<{ by: string | null } | null>(null);
  const [lastChangeBy, setLastChangeBy] = useState<string | null>(null);
  const forms = useRef(new Map<string, number>());
  const [formsVersion, setFormsVersion] = useState(0); // re-render when forms open/close
  const [resetKey, setResetKey] = useState(0); // remounts the panels (closes open forms) after a reload

  // Join the claim's live room: changes and who else is looking.
  useEffect(() => {
    const s = getSocket();
    const watch = () => s.emit('claim:watch', { claimId: id }, () => {});
    watch();
    s.on('connect', watch);
    return () => {
      s.off('connect', watch);
      s.emit('claim:unwatch', { claimId: id });
    };
  }, [id]);
  useSocketEvent<PresenceEvent>('presence', (p) => {
    if (p.claimId === id) setViewers(p.viewers);
  });
  useSocketEvent<{ claimId: number; version: number; actorName: string }>('claim:changed', (e) => {
    if (e.claimId !== id) return;
    if (e.actorName !== user.name) setLastChangeBy(e.actorName);
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['claim-history', id] });
  });

  const registerForm = useCallback((formId: string, version: number | null) => {
    if (version === null) forms.current.delete(formId);
    else forms.current.set(formId, version);
    setFormsVersion((n) => n + 1);
  }, []);

  const claim = query.data;
  const reload = async () => {
    setConflict(null);
    await qc.invalidateQueries({ queryKey: key });
    await qc.invalidateQueries({ queryKey: ['claim-history', id] });
    setResetKey((n) => n + 1);
  };

  const ctx: ClaimCtx | null = claim
    ? {
        claim,
        can: (a) => claim.allowedActions.includes(a),
        registerForm,
        mutate: async (path, body, opts) => {
          try {
            const updated = await api<ClaimDetail>(`/claims/${id}${path}`, { method: opts?.method ?? 'POST', body });
            qc.setQueryData(key, updated);
            void qc.invalidateQueries({ queryKey: ['claim-history', id] });
            void qc.invalidateQueries({ queryKey: ['claims'] });
            if (opts?.done) notifyDone(opts.done);
            return true;
          } catch (e) {
            if (opts?.onError?.(e)) return false;
            if (isConflict(e)) setConflict({ by: lastChangeBy });
            else notifyError(e);
            return false;
          }
        },
      }
    : null;

  void formsVersion;
  const staleForm = claim ? [...forms.current.values()].some((v) => v < claim.version) : false;

  if (query.isPending) return <Group justify="center" p="xl"><Loader /></Group>;
  if (query.isError || !claim || !ctx) {
    const notFound = query.error instanceof ApiError && query.error.status === 404;
    return notFound ? (
      <Stack align="flex-start">
        <Title order={3}>Claim not found</Title>
        <Text c="dimmed">It doesn’t exist, or it isn’t one you can see.</Text>
        <Button component={Link} to="/claims" variant="light">Back to claims</Button>
      </Stack>
    ) : (
      <ErrorState error={query.error} onRetry={() => void query.refetch()} />
    );
  }

  const others = viewers.filter((v) => v.id !== user.id);

  return (
    <ClaimContext.Provider value={ctx}>
      <Stack gap="md">
        <Anchor component={Link} to="/claims" size="sm">
          <Group gap={4}><IconArrowLeft size={14} /> Claims</Group>
        </Anchor>
        <ClaimHeader claim={claim} others={others} />
        {staleForm && (
          <Alert color="amber" title="This claim changed while you were editing">
            <Group justify="space-between" wrap="wrap">
              <Text size="sm">
                {lastChangeBy ?? 'Someone'} saved a change after you started. Saving now would be refused, so nothing of theirs gets overwritten. Reload to see the latest version.
              </Text>
              <Button size="xs" color="amber" leftSection={<IconRefresh size={14} />} onClick={reload}>Reload claim</Button>
            </Group>
          </Alert>
        )}
        <Grid gutter="md" key={resetKey}>
          <Grid.Col span={{ base: 12, lg: 7 }}>
            <Stack gap="md">
              <ValuesPanel />
              <ApprovalPanel />
              <QaPanel />
              <PaymentsPanel />
              <CommentsPanel />
            </Stack>
          </Grid.Col>
          <Grid.Col span={{ base: 12, lg: 5 }}>
            <Card withBorder padding="sm">
              <Tabs defaultValue="form" keepMounted={false}>
                <Tabs.List>
                  <Tabs.Tab value="form">Claim form</Tabs.Tab>
                  <Tabs.Tab value="history">History</Tabs.Tab>
                </Tabs.List>
                <Tabs.Panel value="form" pt="sm">
                  <FormViewer claim={claim} />
                </Tabs.Panel>
                <Tabs.Panel value="history" pt="sm">
                  <HistoryPanel claimId={claim.id} />
                </Tabs.Panel>
              </Tabs>
            </Card>
          </Grid.Col>
        </Grid>
      </Stack>
      <Modal opened={conflict !== null} onClose={() => setConflict(null)} title="Someone else changed this claim" centered>
        <ConflictBody by={conflict?.by ?? null} onReload={reload} onClose={() => setConflict(null)} />
      </Modal>
    </ClaimContext.Provider>
  );
}

function ConflictBody({ by, onReload, onClose }: { by: string | null; onReload: () => void; onClose: () => void }) {
  return (
    <Stack>
      <Text size="sm">
        {by ? `${by} saved` : 'Another person saved'} a change to this claim after you opened it. Your change was not saved, so nothing of theirs was overwritten.
      </Text>
      <Text size="sm">Reload to see the latest version, then make your change again if it still applies.</Text>
      <Group justify="flex-end">
        <Button variant="default" onClick={onClose}>Keep my edits on screen</Button>
        <Button leftSection={<IconRefresh size={16} />} onClick={onReload}>Reload claim</Button>
      </Group>
    </Stack>
  );
}

const TRACK: Array<{ state: ClaimState; label: string }> = [
  { state: 'reported', label: 'Reported' },
  { state: 'in_assessment', label: 'In assessment' },
  { state: 'approved', label: 'Approved' },
  { state: 'partly_paid', label: 'Partly paid' },
  { state: 'settled', label: 'Settled' },
];
const ORDER: Record<ClaimState, number> = { reported: 0, in_assessment: 1, information_requested: 1, approved: 2, partly_paid: 3, settled: 4, denied: -1 };

/** Where the claim is in its life: a stepped track (the states really are a sequence). */
function Lifecycle({ claim }: { claim: ClaimDetail }) {
  let steps: Array<{ key: string; label: string; state: 'done' | 'current' | 'todo' | 'denied' }>;
  if (claim.state === 'denied') {
    steps = [
      ...(claim.approval ? ['Reported', 'In assessment'] : ['Reported']).map((label) => ({ key: label, label, state: 'done' as const })),
      { key: 'denied', label: 'Denied', state: 'denied' },
    ];
  } else {
    const at = ORDER[claim.state];
    steps = TRACK.map((step, i) => {
      const label = i === 1 && claim.state === 'information_requested' ? 'Information requested' : step.label;
      const skipped = step.state === 'partly_paid' && claim.state === 'settled' && claim.payments.length <= 1;
      const s = i < at ? 'done' : i === at ? 'current' : 'todo';
      return { key: step.state, label, state: skipped ? 'todo' : s };
    });
  }
  const currentIndex = steps.findIndex((s) => s.state === 'current' || s.state === 'denied');
  const current = steps[currentIndex];
  return (
    <div>
      <div className="lifecycle" aria-label="Claim progress">
        {steps.map((s) => (
          <div key={s.key} className="lifecycle-step" data-state={s.state} aria-current={s.state === 'current' || s.state === 'denied' ? 'step' : undefined}>
            <span className="lifecycle-label">{s.label}</span>
          </div>
        ))}
      </div>
      {current && (
        <Text size="sm" mt={6} className="lifecycle-caption" aria-hidden="true">
          <Text span fw={650} c={current.state === 'denied' ? 'brick.8' : undefined}>{current.label}</Text>
          <Text span c="dimmed">{current.state === 'denied' ? ', closed' : `, step ${currentIndex + 1} of ${steps.length}`}</Text>
        </Text>
      )}
    </div>
  );
}

function ClaimHeader({ claim, others }: { claim: ClaimDetail; others: PresenceViewer[] }) {
  const now = useNow();
  const onTime = claim.acknowledgedAt ? new Date(claim.acknowledgedAt) <= new Date(claim.ackDeadlineAt) : null;
  return (
    <Card withBorder padding="md">
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <Stack gap={4}>
            <Group gap="sm" align="center">
              <Title order={1} fz={{ base: 24, sm: 30 }} className="ref">{claim.reference}</Title>
              <StateBadge state={claim.state} />
              {claim.overdue && <Badge color="brick" variant="filled">Overdue</Badge>}
            </Group>
            <Text c="dimmed" size="sm">
              {claim.values.policyholderName ?? 'Policyholder not known yet'}
              {claim.externalReference ? `, partner reference ${claim.externalReference}` : ''}
              {claim.createdBy.type === 'api_key' ? `, sent in by ${claim.createdBy.label}` : ''}
            </Text>
          </Stack>
          {others.length > 0 && (
            <Group gap="xs" aria-live="polite">
              <Text size="xs" c="dimmed">Also viewing</Text>
              <Avatar.Group spacing="xs">
                {others.map((v) => (
                  <Tooltip key={v.id} label={`${v.name}, ${ROLE_LABEL[v.role]}`} withArrow>
                    <Avatar size={30} radius="xl" color="heron" variant="filled">
                      {v.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join('')}
                    </Avatar>
                  </Tooltip>
                ))}
              </Avatar.Group>
            </Group>
          )}
        </Group>
        <Lifecycle claim={claim} />
        <div className="facts">
          <Fact label="Received"><When at={claim.receivedAt} /></Fact>
          <Fact label={claim.state === 'reported' ? 'Acknowledge by' : 'Acknowledged'}>
            {claim.state === 'reported' ? (
              <Deadline at={claim.ackDeadlineAt} state={claim.state} now={now} />
            ) : claim.acknowledgedAt ? (
              <Group gap={6}>
                <When at={claim.acknowledgedAt} />
                <Badge size="sm" color={onTime ? 'reed' : 'brick'} variant="light">{onTime ? 'On time' : 'Late'}</Badge>
              </Group>
            ) : (
              <Text size="sm" c="dimmed">—</Text>
            )}
          </Fact>
          <Fact label="Amount claimed"><Money value={claim.values.amountClaimed} /></Fact>
          <Fact label="Priority"><PriorityBadge priority={claim.priority} /></Fact>
          {claim.amountPayable !== null && (
            <Fact label="Paid">
              <Text size="sm" span className="num">
                <Money value={claim.amountPaid} /> of <Money value={claim.amountPayable} />
              </Text>
            </Fact>
          )}
        </div>
      </Stack>
    </Card>
  );
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <Box>
      <Text size="xs" c="dimmed">{label}</Text>
      <Box fz="sm">{children}</Box>
    </Box>
  );
}

function FormViewer({ claim }: { claim: ClaimDetail }) {
  const url = `/api/claims/${claim.id}/form`;
  return (
    <Stack gap="xs">
      <Group justify="space-between" wrap="nowrap" gap="sm">
        <Text size="sm" truncate title={claim.document.name} style={{ minWidth: 0 }}>{claim.document.name}</Text>
        <Anchor href={url} target="_blank" rel="noopener" size="sm" style={{ flexShrink: 0 }}>Open in a new tab</Anchor>
      </Group>
      <iframe className="pdf-frame" src={url} title={`Claim form for ${claim.reference}`} />
    </Stack>
  );
}

