import { Button, Card, Loader, Table, Text } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { ItemsResponse, ProcessingFailure } from '../../api/types';
import { Empty, ErrorState, PageHeader, StateBadge, When } from '../../components/common';
import { notifyDone, notifyError } from '../../lib/errors';
import { useDebounced, useSocketEvent } from '../../lib/realtime';

export function ProcessingFailuresPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['processing-failures'], queryFn: () => api<ItemsResponse<ProcessingFailure>>('/claims/processing-failures') });
  const refresh = useDebounced(() => void qc.invalidateQueries({ queryKey: ['processing-failures'] }), 500);
  useSocketEvent('claims:changed', refresh);
  const [busy, setBusy] = useState<number | null>(null);

  async function retry(id: number) {
    setBusy(id);
    try {
      await api(`/claims/${id}/retry-processing`, { method: 'POST' });
      await qc.invalidateQueries({ queryKey: ['processing-failures'] });
      notifyDone('The form will be read again.');
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <PageHeader title="Unread claim forms" description="Forms Heron couldn’t read, for example scans with no text in them. Retry after a temporary fault, or open the claim and enter the values by hand." />
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Card withBorder padding={0}>
          <Table.ScrollContainer minWidth={720}>
            <Table className="stack-table">
              <Table.Thead><Table.Tr><Table.Th>Claim</Table.Th><Table.Th>State</Table.Th><Table.Th>Form</Table.Th><Table.Th>Why it failed</Table.Th><Table.Th>Received</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {q.data?.items.map((f) => (
                  <Table.Tr key={f.id}>
                    <Table.Td data-primary><Link to={`/claims/${f.id}`} className="ref">{f.reference}</Link></Table.Td>
                    <Table.Td data-label="State"><StateBadge state={f.state} /></Table.Td>
                    <Table.Td data-label="Form"><Text size="sm" truncate maw={180}>{f.documentName}</Text></Table.Td>
                    <Table.Td data-label="Why it failed"><Text size="sm" maw={320}>{f.processingError ?? '—'}</Text></Table.Td>
                    <Table.Td data-label="Received"><Text size="sm"><When at={f.receivedAt} /></Text></Table.Td>
                    <Table.Td ta="right">
                      <Button size="xs" variant="light" leftSection={<IconRefresh size={14} />} loading={busy === f.id} onClick={() => void retry(f.id)}>Read again</Button>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {q.isPending && <Loader size="sm" m="md" />}
          {q.data?.items.length === 0 && <Empty>Every claim form has been read.</Empty>}
        </Card>
      )}
    </>
  );
}
