import { Badge, Button, Card, Loader, Table, Text } from '@mantine/core';
import { IconDownload } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api/client';
import { CLAIM_STATE_LABELS, type ClaimExport, type ExportStatus, type ItemsResponse, type StoredClaimFilters } from '../api/types';
import { Empty, ErrorState, PageHeader, When } from '../components/common';
import { formatDate, formatNumber } from '../lib/format';
import { useSocketEvent } from '../lib/realtime';

const STATUS: Record<ExportStatus, [string, string]> = {
  queued: ['gray', 'Waiting to start'],
  running: ['heron', 'Building file'],
  ready: ['reed', 'Ready'],
  failed: ['brick', 'Failed'],
};

function describeFilters(f: StoredClaimFilters): string {
  const parts: string[] = [];
  if (f.states?.length) parts.push(f.states.map((s) => CLAIM_STATE_LABELS[s]).join(', '));
  if (f.lossTypes?.length) parts.push(f.lossTypes.join(', '));
  if (f.approverId) parts.push('one approver');
  if (f.policyId) parts.push('one policy');
  if (f.receivedFrom || f.receivedTo) parts.push(`received ${formatDate(f.receivedFrom)} to ${formatDate(f.receivedTo)}`);
  return parts.length ? parts.join('; ') : 'All claims you can see';
}

export function ExportsPage() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['exports'], queryFn: () => api<ItemsResponse<ClaimExport>>('/exports') });
  useSocketEvent('export:updated', () => void qc.invalidateQueries({ queryKey: ['exports'] }));
  return (
    <>
      <PageHeader
        title="Exports"
        description="CSV files of filtered claim lists. Large exports build in the background; this page updates when a file is ready. Start one from the claim list with “Export to CSV”."
      />
      {q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Card withBorder padding={0}>
          <Table.ScrollContainer minWidth={640}>
            <Table className="stack-table">
              <Table.Thead>
                <Table.Tr><Table.Th>Requested</Table.Th><Table.Th>Claims included</Table.Th><Table.Th>Status</Table.Th><Table.Th ta="right">Rows</Table.Th><Table.Th /></Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {q.data?.items.map((e) => (
                  <Table.Tr key={e.id}>
                    <Table.Td data-label="Requested"><Text size="sm"><When at={e.createdAt} /></Text></Table.Td>
                    <Table.Td data-label="Claims included"><Text size="sm">{describeFilters(e.filters)}</Text>{e.error && <Text size="xs" c="brick.8">{e.error}</Text>}</Table.Td>
                    <Table.Td data-label="Status">
                      <Badge color={STATUS[e.status][0]} variant="light" leftSection={e.status === 'running' ? <Loader size={10} color="heron" /> : undefined}>
                        {STATUS[e.status][1]}
                      </Badge>
                    </Table.Td>
                    <Table.Td data-label="Rows" ta="right" className="num">{e.rowCount === null ? '—' : formatNumber(e.rowCount)}</Table.Td>
                    <Table.Td ta="right">
                      {e.status === 'ready' && (
                        <Button size="xs" component="a" href={`/api/exports/${e.id}/download`} leftSection={<IconDownload size={14} />}>Download CSV</Button>
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {q.isPending && <Loader size="sm" m="md" />}
          {q.data?.items.length === 0 && <Empty>No exports yet. Filter the claim list, then choose “Export to CSV”.</Empty>}
        </Card>
      )}
    </>
  );
}
