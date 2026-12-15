import { Badge, Button, Card, Group, Modal, NumberInput, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { useDebouncedValue } from '@mantine/hooks';
import { IconPlus, IconSearch } from '@tabler/icons-react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import { COVER_TYPES, type CoverType, type Policy, type PolicyListResponse } from '../api/types';
import { Empty, ErrorState, Money, PageHeader, Pager } from '../components/common';
import { errorMessage, notifyDone } from '../lib/errors';
import { formatDate } from '../lib/format';
import { useSession } from '../lib/session';

const PAGE_SIZE = 25;

export function PoliciesPage() {
  const { is } = useSession();
  const [q, setQ] = useState('');
  const [debounced] = useDebouncedValue(q, 250);
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<Policy | 'new' | null>(null);
  const query = useQuery({
    queryKey: ['policies', 'list', debounced, page],
    queryFn: () => api<PolicyListResponse>('/policies', { query: { q: debounced || undefined, page, pageSize: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });
  const canSeeDob = is('admin');

  return (
    <>
      <PageHeader
        title="Policies"
        description={canSeeDob ? undefined : 'You can enter or change a policyholder’s date of birth, but it isn’t shown once saved. Adjusters and Admins can see it for identity checks.'}
        actions={<Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>Add policy</Button>}
      />
      <TextInput
        leftSection={<IconSearch size={16} />}
        placeholder="Search by policy number or policyholder name"
        value={q}
        onChange={(e) => { setQ(e.currentTarget.value); setPage(1); }}
        maw={420}
        mb="md"
        aria-label="Search policies"
      />
      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <Card withBorder padding={0}>
          <Table.ScrollContainer minWidth={720}>
            <Table className="stack-table">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Policy number</Table.Th>
                  <Table.Th>Policyholder</Table.Th>
                  <Table.Th>Cover</Table.Th>
                  <Table.Th ta="right">Excess</Table.Th>
                  <Table.Th>Date of birth</Table.Th>
                  <Table.Th />
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {query.data?.items.map((p) => (
                  <Table.Tr key={p.id}>
                    <Table.Td data-primary className="ref">{p.policyNumber}</Table.Td>
                    <Table.Td data-label="Policyholder">{p.policyholderName}</Table.Td>
                    <Table.Td data-label="Cover">{p.coverType}</Table.Td>
                    <Table.Td data-label="Excess" ta="right"><Money value={p.excess} /></Table.Td>
                    <Table.Td data-label="Date of birth">
                      {p.dateOfBirth ? formatDate(p.dateOfBirth) : p.hasDateOfBirth ? <Badge variant="light" color="gray">Recorded</Badge> : <Text size="sm" c="dimmed">Not recorded</Text>}
                    </Table.Td>
                    <Table.Td ta="right"><Button size="xs" variant="subtle" onClick={() => setEditing(p)} aria-label={`Edit policy ${p.policyNumber}`}>Edit</Button></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {query.data?.items.length === 0 && <Empty>{debounced ? 'No policy matches that search.' : 'No policies yet. Add the first one.'}</Empty>}
        </Card>
      )}
      {query.data && <Pager page={page} pageSize={PAGE_SIZE} total={query.data.total} onChange={setPage} />}
      {editing && <PolicyDialog policy={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function PolicyDialog({ policy, onClose }: { policy: Policy | null; onClose: () => void }) {
  const qc = useQueryClient();
  const { is } = useSession();
  const [number, setNumber] = useState(policy?.policyNumber ?? '');
  const [holder, setHolder] = useState(policy?.policyholderName ?? '');
  const [cover, setCover] = useState<CoverType | null>(policy?.coverType ?? null);
  const [excess, setExcess] = useState<string | number>(policy?.excess ?? '');
  // Date of birth: Handlers can set or replace it but never read it back.
  const [dob, setDob] = useState<string | null>(policy?.dateOfBirth ?? null);
  const [changeDob, setChangeDob] = useState(!policy);
  const [removeDob, setRemoveDob] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hidden = !!policy && policy.hasDateOfBirth && policy.dateOfBirth === undefined && !is('admin', 'adjuster');

  async function save() {
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = { policyNumber: number.trim(), policyholderName: holder.trim(), coverType: cover, excess: String(excess) };
    if (!policy) body.dateOfBirth = dob;
    else if (removeDob) body.dateOfBirth = null;
    else if (changeDob && dob !== (policy.dateOfBirth ?? null)) body.dateOfBirth = dob;
    try {
      await api(policy ? `/policies/${policy.id}` : '/policies', { method: policy ? 'PATCH' : 'POST', body });
      await qc.invalidateQueries({ queryKey: ['policies'] });
      notifyDone(policy ? 'Policy saved.' : 'Policy added.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal opened onClose={onClose} title={policy ? `Edit policy ${policy.policyNumber}` : 'Add a policy'} size="lg">
      <Stack>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput label="Policy number" required value={number} onChange={(e) => setNumber(e.currentTarget.value)} maxLength={50} />
          <TextInput label="Policyholder name" required value={holder} onChange={(e) => setHolder(e.currentTarget.value)} maxLength={200} />
          <Select label="Cover type" required data={[...COVER_TYPES]} value={cover} onChange={(v) => setCover(v as CoverType | null)} allowDeselect={false} />
          <NumberInput label="Excess" description="What the policyholder pays towards any claim" required value={excess} onChange={setExcess} decimalScale={2} min={0} thousandSeparator="," hideControls />
        </SimpleGrid>
        <Card withBorder padding="sm" bg="gray.0">
          <Stack gap="xs">
            <Text size="sm" fw={600}>Policyholder’s date of birth</Text>
            {hidden && !changeDob && !removeDob && (
              <Text size="sm" c="dimmed">A date of birth is on file. Only Adjusters and Admins can see it.</Text>
            )}
            {policy && !policy.hasDateOfBirth && !changeDob && <Text size="sm" c="dimmed">None recorded.</Text>}
            {policy?.dateOfBirth && !changeDob && !removeDob && <Text size="sm">{formatDate(policy.dateOfBirth)}</Text>}
            {(changeDob || !policy) && !removeDob ? (
              <DateInput label={hidden ? 'New date of birth' : 'Date of birth'} valueFormat="D MMM YYYY" value={dob} onChange={setDob} clearable maxDate={new Date()} minDate={new Date('1900-01-01')} defaultLevel="decade" w={240} />
            ) : null}
            {policy && (
              <Group gap="md">
                {!changeDob && !removeDob && (
                  <Button size="xs" variant="light" onClick={() => { setChangeDob(true); if (hidden) setDob(null); }}>
                    {policy.hasDateOfBirth ? 'Change date of birth' : 'Add date of birth'}
                  </Button>
                )}
                {policy.hasDateOfBirth && <Switch size="xs" label="Remove the date of birth" checked={removeDob} onChange={(e) => setRemoveDob(e.currentTarget.checked)} />}
              </Group>
            )}
          </Stack>
        </Card>
        {error && <Text c="brick.8" size="sm">{error}</Text>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!number.trim() || !holder.trim() || !cover || excess === ''}>{policy ? 'Save policy' : 'Add policy'}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
