import { Alert, Anchor, Badge, Button, Card, Code, CopyButton, Group, Modal, SegmentedControl, Stack, Table, Text, TextInput } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconCopy, IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import type { ApiKey, ApiKeyAccess, CreateApiKeyResponse, ItemsResponse } from '../../api/types';
import { ErrorState, PageHeader, When } from '../../components/common';
import { errorMessage, notifyDone, notifyError } from '../../lib/errors';

export function ApiKeysPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['api-keys'], queryFn: () => api<ItemsResponse<ApiKey>>('/api-keys') });
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreateApiKeyResponse | null>(null);

  function revoke(k: ApiKey) {
    modals.openConfirmModal({
      title: `Revoke “${k.name}”?`,
      children: <Text size="sm">Partner systems using this key stop working straight away. This can’t be undone.</Text>,
      labels: { confirm: 'Revoke key', cancel: 'Keep key' },
      confirmProps: { color: 'brick' },
      onConfirm: async () => {
        try {
          await api(`/api-keys/${k.id}/revoke`, { method: 'POST' });
          await qc.invalidateQueries({ queryKey: ['api-keys'] });
          notifyDone(`Revoked “${k.name}”.`);
        } catch (e) {
          notifyError(e);
        }
      },
    });
  }

  return (
    <>
      <PageHeader
        title="API keys"
        description={<>Keys let partner systems use the public API: list and read claims, send in claim forms and record payments. Each key may make 120 requests a minute. <Anchor href="/public/docs/" target="_blank">Read the API documentation</Anchor>.</>}
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => setCreating(true)}>Create key</Button>}
      />
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Card withBorder padding={0}>
          <Table.ScrollContainer minWidth={760}>
            <Table className="stack-table">
              <Table.Thead><Table.Tr><Table.Th>Name</Table.Th><Table.Th>Key</Table.Th><Table.Th>Access</Table.Th><Table.Th>Created</Table.Th><Table.Th>Last used</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {q.data?.items.map((k) => (
                  <Table.Tr key={k.id} style={{ opacity: k.revokedAt ? 0.55 : 1 }}>
                    <Table.Td data-primary>{k.name}</Table.Td>
                    <Table.Td data-label="Key"><Code>{k.prefix}…</Code></Table.Td>
                    <Table.Td data-label="Access">{k.access === 'read' ? 'Read only' : 'Read and write'}</Table.Td>
                    <Table.Td data-label="Created"><Text size="sm"><When at={k.createdAt} /></Text><Text size="xs" c="dimmed">{k.createdBy?.name}</Text></Table.Td>
                    <Table.Td data-label="Last used"><Text size="sm">{k.lastUsedAt ? <When at={k.lastUsedAt} /> : 'Never'}</Text></Table.Td>
                    <Table.Td ta="right">
                      {k.revokedAt ? (
                        <Badge color="gray" variant="light">Revoked by {k.revokedBy?.name ?? 'an Admin'}</Badge>
                      ) : (
                        <Button size="xs" variant="subtle" color="brick" onClick={() => revoke(k)}>Revoke</Button>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Card>
      )}
      {creating && <CreateKeyDialog onClose={() => setCreating(false)} onCreated={(r) => { setCreating(false); setCreated(r); }} />}
      <Modal opened={!!created} onClose={() => setCreated(null)} title="Copy your new key now" size="lg" closeOnClickOutside={false}>
        {created && (
          <Stack>
            <Alert color="amber">This is the only time the full key is shown. Store it in the partner system’s secrets now.</Alert>
            <Group gap="xs" wrap="nowrap">
              <Code block style={{ flex: 1, wordBreak: 'break-all' }}>{created.key}</Code>
              <CopyButton value={created.key}>
                {({ copied, copy }) => <Button leftSection={<IconCopy size={14} />} onClick={copy} variant={copied ? 'light' : 'filled'}>{copied ? 'Copied' : 'Copy'}</Button>}
              </CopyButton>
            </Group>
            <Text size="sm" c="dimmed">Send it as <Code>Authorization: Bearer {created.apiKey.prefix}…</Code> on each request.</Text>
            <Group justify="flex-end"><Button onClick={() => setCreated(null)}>I’ve stored the key</Button></Group>
          </Stack>
        )}
      </Modal>
    </>
  );
}

function CreateKeyDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (r: CreateApiKeyResponse) => void }) {
  const qc = useQueryClient();
  const [name, setName] = useState('');
  const [access, setAccess] = useState<ApiKeyAccess>('read');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function create() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<CreateApiKeyResponse>('/api-keys', { method: 'POST', body: { name: name.trim(), access } });
      await qc.invalidateQueries({ queryKey: ['api-keys'] });
      onCreated(r);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal opened onClose={onClose} title="Create an API key">
      <Stack>
        <TextInput label="Name" description="Which partner system uses it, so you know what breaks if it’s revoked" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={100} data-autofocus />
        <Stack gap={4}>
          <Text size="sm" fw={500}>Access</Text>
          <SegmentedControl value={access} onChange={(v) => setAccess(v as ApiKeyAccess)} data={[{ value: 'read', label: 'Read only' }, { value: 'read_write', label: 'Read and write' }]} />
          <Text size="xs" c="dimmed">{access === 'read' ? 'Can list and read claims.' : 'Can also send in claim forms and record payments.'}</Text>
        </Stack>
        {error && <Text c="brick.8" size="sm">{error}</Text>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={create} loading={busy} disabled={!name.trim()}>Create key</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
