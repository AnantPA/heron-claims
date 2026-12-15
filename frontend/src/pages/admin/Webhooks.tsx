import { Alert, Badge, Button, Card, Checkbox, Code, CopyButton, Drawer, Group, Modal, Stack, Switch, Table, Text, TextInput, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconCopy, IconPlus, IconSend } from '@tabler/icons-react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import { WEBHOOK_EVENT_TYPES, type ItemsResponse, type Webhook, type WebhookDeliveryListResponse, type WebhookEventType } from '../../api/types';
import { Empty, ErrorState, PageHeader, Pager, When } from '../../components/common';
import { errorMessage, notifyDone, notifyError } from '../../lib/errors';

const EVENT_HELP: Record<WebhookEventType, string> = {
  'claim.status_changed': 'A claim moves to a new state',
  'claim.approved': 'A claim gets all the approvals it needs',
  'claim.payment_recorded': 'A payment is recorded on a claim',
};

export function WebhooksPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['webhooks'], queryFn: () => api<ItemsResponse<Webhook>>('/webhooks') });
  const [editing, setEditing] = useState<Webhook | 'new' | null>(null);
  const [log, setLog] = useState<Webhook | null>(null);

  async function toggle(w: Webhook, enabled: boolean) {
    try {
      await api(`/webhooks/${w.id}`, { method: 'PATCH', body: { enabled } });
      await qc.invalidateQueries({ queryKey: ['webhooks'] });
    } catch (e) {
      notifyError(e);
    }
  }
  function remove(w: Webhook) {
    modals.openConfirmModal({
      title: 'Delete this webhook?',
      children: <Text size="sm">{w.url} stops receiving events. Its delivery log is deleted too.</Text>,
      labels: { confirm: 'Delete webhook', cancel: 'Keep it' },
      confirmProps: { color: 'brick' },
      onConfirm: async () => {
        try {
          await api(`/webhooks/${w.id}`, { method: 'DELETE' });
          await qc.invalidateQueries({ queryKey: ['webhooks'] });
          notifyDone('Webhook deleted.');
        } catch (e) {
          notifyError(e);
        }
      },
    });
  }

  return (
    <>
      <PageHeader
        title="Webhooks"
        description="Heron posts JSON to these addresses when claims change, signed with each webhook’s secret in the Heron-Signature header. Failed deliveries are retried with increasing waits."
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>Add webhook</Button>}
      />
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Stack gap="sm">
          {q.data?.items.length === 0 && <Card withBorder><Empty>No webhooks yet.</Empty></Card>}
          {q.data?.items.map((w) => (
            <Card key={w.id} withBorder padding="md">
              <Group justify="space-between" align="flex-start" wrap="wrap">
                <Stack gap={6} style={{ minWidth: 0, flex: 1 }}>
                  <Text fw={650} style={{ wordBreak: 'break-all' }}>{w.url}</Text>
                  <Group gap={6}>{w.events.map((e) => <Badge key={e} variant="light">{e}</Badge>)}</Group>
                  <Group gap="xs" wrap="nowrap">
                    <Text size="xs" c="dimmed">Signing secret</Text>
                    <Code>{w.secret.slice(0, 10)}…</Code>
                    <CopyButton value={w.secret}>
                      {({ copied, copy }) => (
                        <Tooltip label={copied ? 'Copied' : 'Copy secret'}><Button size="compact-xs" variant="subtle" onClick={copy} leftSection={<IconCopy size={12} />}>{copied ? 'Copied' : 'Copy'}</Button></Tooltip>
                      )}
                    </CopyButton>
                  </Group>
                </Stack>
                <Group gap="xs">
                  <Switch label="On" checked={w.enabled} onChange={(e) => void toggle(w, e.currentTarget.checked)} />
                  <Button size="xs" variant="light" onClick={() => setLog(w)}>Delivery log</Button>
                  <Button size="xs" variant="default" onClick={() => setEditing(w)}>Edit</Button>
                  <Button size="xs" variant="subtle" color="brick" onClick={() => remove(w)}>Delete</Button>
                </Group>
              </Group>
            </Card>
          ))}
        </Stack>
      )}
      {editing && <WebhookDialog webhook={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
      <Drawer opened={!!log} onClose={() => setLog(null)} position="right" size="xl" title={log ? `Deliveries to ${log.url}` : ''}>
        {log && <DeliveryLog webhook={log} />}
      </Drawer>
    </>
  );
}

function WebhookDialog({ webhook, onClose }: { webhook: Webhook | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [url, setUrl] = useState(webhook?.url ?? 'https://');
  const [events, setEvents] = useState<string[]>(webhook?.events ?? [...WEBHOOK_EVENT_TYPES]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api(webhook ? `/webhooks/${webhook.id}` : '/webhooks', { method: webhook ? 'PATCH' : 'POST', body: { url: url.trim(), events } });
      await qc.invalidateQueries({ queryKey: ['webhooks'] });
      notifyDone(webhook ? 'Webhook saved.' : 'Webhook added.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal opened onClose={onClose} title={webhook ? 'Edit webhook' : 'Add a webhook'} size="lg">
      <Stack>
        <TextInput label="URL" description="Full http:// or https:// address that accepts POST requests" value={url} onChange={(e) => setUrl(e.currentTarget.value)} maxLength={2000} />
        <Checkbox.Group label="Send these events" value={events} onChange={setEvents}>
          <Stack gap={6} mt={6}>
            {WEBHOOK_EVENT_TYPES.map((e) => <Checkbox key={e} value={e} label={e} description={EVENT_HELP[e]} />)}
          </Stack>
        </Checkbox.Group>
        {error && <Alert color="brick">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!events.length || !/^https?:\/\/.+/.test(url.trim())}>{webhook ? 'Save webhook' : 'Add webhook'}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function DeliveryLog({ webhook }: { webhook: Webhook }) {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const q = useQuery({
    queryKey: ['deliveries', webhook.id, page],
    queryFn: () => api<WebhookDeliveryListResponse>(`/webhooks/${webhook.id}/deliveries`, { query: { page, pageSize: 25 } }),
    placeholderData: keepPreviousData,
    refetchInterval: 5000,
  });
  async function resend(id: number) {
    try {
      await api(`/webhooks/${webhook.id}/deliveries/${id}/resend`, { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['deliveries', webhook.id] });
      notifyDone('Delivery queued to send again.');
    } catch (e) {
      notifyError(e);
    }
  }
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const color = { delivered: 'reed', pending: 'heron', failed: 'brick' } as const;
  return (
    <Stack>
      <Table.ScrollContainer minWidth={640}>
        <Table className="stack-table">
          <Table.Thead><Table.Tr><Table.Th>Event</Table.Th><Table.Th>Claim</Table.Th><Table.Th>Status</Table.Th><Table.Th>Attempts</Table.Th><Table.Th>Last try</Table.Th><Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {q.data?.items.map((d) => (
              <Table.Tr key={d.id}>
                <Table.Td data-label="Event"><Text size="sm">{d.eventType}</Text><Text size="xs" c="dimmed"><When at={d.createdAt} /></Text></Table.Td>
                <Table.Td data-label="Claim">{d.claimId ? <Link to={`/claims/${d.claimId}`} className="ref">{d.claimReference}</Link> : '—'}</Table.Td>
                <Table.Td data-label="Status">
                  <Badge color={color[d.status]} variant="light">{d.status === 'pending' ? 'Sending' : d.status === 'delivered' ? 'Delivered' : 'Failed'}</Badge>
                  {(d.lastStatusCode || d.lastError) && d.status !== 'delivered' && (
                    <Text size="xs" c="dimmed" lineClamp={2} maw={220}>{d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : ''} {d.lastError ?? ''}</Text>
                  )}
                </Table.Td>
                <Table.Td data-label="Attempts" className="num">{d.attempts}</Table.Td>
                <Table.Td data-label="Last try"><Text size="sm">{d.lastAttemptAt ? <When at={d.lastAttemptAt} /> : '—'}</Text></Table.Td>
                <Table.Td ta="right">
                  {d.status !== 'pending' && (
                    <Button size="compact-xs" variant="subtle" leftSection={<IconSend size={12} />} onClick={() => void resend(d.id)}>Send again</Button>
                  )}
                </Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </Table.ScrollContainer>
      {q.data?.items.length === 0 && <Empty>Nothing sent yet. Deliveries appear here as claims change.</Empty>}
      {q.data && <Pager page={page} pageSize={25} total={q.data.total} onChange={setPage} />}
    </Stack>
  );
}
