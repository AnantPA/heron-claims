import { Badge, Card, Group, Loader, Select, Stack, Table, Text } from '@mantine/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { AuditEntityType, AuditListResponse, DirectoryUser, ItemsResponse } from '../../api/types';
import { Empty, ErrorState, PageHeader, Pager, When } from '../../components/common';
import { describeAudit } from '../../lib/auditText';
import { useSession } from '../../lib/session';

const ENTITY: Array<{ value: AuditEntityType; label: string }> = [
  { value: 'claim', label: 'Claims' },
  { value: 'payment', label: 'Payments' },
  { value: 'rule', label: 'Approval rules' },
  { value: 'api_key', label: 'API keys' },
  { value: 'policy_dob', label: 'Dates of birth' },
  { value: 'webhook', label: 'Webhooks' },
];
const PAGE_SIZE = 50;

export function AuditPage() {
  const { currency } = useSession();
  const [entityType, setEntityType] = useState<string | null>(null);
  const [actor, setActor] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const directory = useQuery({ queryKey: ['directory'], queryFn: () => api<ItemsResponse<DirectoryUser>>('/users/directory'), staleTime: 60_000 });
  const q = useQuery({
    queryKey: ['audit', entityType, actor, page],
    queryFn: () => api<AuditListResponse>('/audit', { query: { entityType: entityType ?? undefined, actorUserId: actor ?? undefined, page, pageSize: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });
  return (
    <>
      <PageHeader title="Audit history" description="Who changed what, and when, across claims, payments, approval rules, API keys, webhooks and policyholders’ dates of birth. Changes made through the public API name the key." />
      <Group mb="md" gap="sm">
        <Select label="What changed" placeholder="Everything" data={ENTITY} value={entityType} onChange={(v) => { setEntityType(v); setPage(1); }} clearable w={220} />
        <Select
          label="Changed by"
          placeholder="Anyone"
          data={(directory.data?.items ?? []).map((u) => ({ value: String(u.id), label: u.name }))}
          value={actor}
          onChange={(v) => { setActor(v); setPage(1); }}
          clearable
          searchable
          w={220}
        />
      </Group>
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Card withBorder padding={0}>
          <Table.ScrollContainer minWidth={760}>
            <Table verticalSpacing="sm" className="stack-table">
              <Table.Thead><Table.Tr><Table.Th w={170}>When</Table.Th><Table.Th w={220}>Who</Table.Th><Table.Th>What</Table.Th></Table.Tr></Table.Thead>
              <Table.Tbody>
                {q.data?.items.map((e) => {
                  const { text, detail } = describeAudit(e, currency);
                  return (
                    <Table.Tr key={e.id}>
                      <Table.Td data-label="When"><Text size="sm"><When at={e.createdAt} /></Text></Table.Td>
                      <Table.Td data-label="Who">
                        <Stack gap={2}>
                          <Text size="sm">{e.actor.label}</Text>
                          {e.actor.type !== 'user' && <Badge size="xs" variant="light" color={e.actor.type === 'api_key' ? 'amber' : 'gray'}>{e.actor.type === 'api_key' ? 'Public API' : 'Automatic'}</Badge>}
                        </Stack>
                      </Table.Td>
                      <Table.Td data-label="What">
                        <Text size="sm">
                          {text}
                          {e.claimId && <>{' '}<Link to={`/claims/${e.claimId}`}>(view claim)</Link></>}
                        </Text>
                        {detail?.filter(Boolean).map((l, i) => <Text key={i} size="xs" c="dimmed" lineClamp={3}>{l}</Text>)}
                      </Table.Td>
                    </Table.Tr>
                  );
                })}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {q.isPending && <Loader size="sm" m="md" />}
          {q.data?.items.length === 0 && <Empty>Nothing recorded for these filters.</Empty>}
        </Card>
      )}
      {q.data && <Pager page={page} pageSize={PAGE_SIZE} total={q.data.total} onChange={setPage} />}
    </>
  );
}
