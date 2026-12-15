import { Badge, Box, Button, Card, Group, MultiSelect, Select, Skeleton, Stack, Table, Text, UnstyledButton } from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { useDebouncedValue } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import {
  IconArrowDown, IconArrowsSort, IconArrowUp, IconChevronDown, IconFileExport, IconFilter, IconSelector, IconUpload, IconX,
} from '@tabler/icons-react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api/client';
import {
  CLAIM_STATE_LABELS, CLAIM_STATES, LOSS_TYPES,
  type ClaimExport, type ClaimFilterParams, type ClaimListItem, type ClaimListResponse, type ClaimSortKey, type ClaimState, type DirectoryUser,
  type ItemsResponse, type LossType, type Policy, type PolicyListResponse, type SortDirection,
} from '../api/types';
import { Deadline, Empty, ErrorState, Money, PageHeader, Pager, PriorityBadge, StateBadge, When } from '../components/common';
import { UploadClaimModal } from '../components/UploadClaimModal';
import { notifyError } from '../lib/errors';
import { formatDate, formatNumber } from '../lib/format';
import { useDebounced, useSocketEvent } from '../lib/realtime';
import { useSession } from '../lib/session';
import { useNow } from '../lib/useNow';
import { combobox } from '../theme';

const PAGE_SIZE = 25;

/** The sortable columns, for the phone layout where there are no column headers to click. */
const SORTS: Array<{ value: ClaimSortKey; label: string }> = [
  { value: 'receivedAt', label: 'Received' },
  { value: 'ackDeadlineAt', label: 'Acknowledge by' },
  { value: 'amountClaimed', label: 'Amount claimed' },
  { value: 'priority', label: 'Priority' },
  { value: 'state', label: 'State' },
  { value: 'reference', label: 'Claim reference' },
];

/** Filters live in the URL, so a filtered list can be bookmarked, shared and exported as it is. */
function useFilters() {
  const [params, setParams] = useSearchParams();
  const list = (k: string) => (params.get(k) ? params.get(k)!.split(',').filter(Boolean) : []);
  const filters: ClaimFilterParams = {
    state: list('state') as ClaimState[],
    lossType: list('lossType') as LossType[],
    approverId: params.get('approverId') ? Number(params.get('approverId')) : undefined,
    policyId: params.get('policyId') ? Number(params.get('policyId')) : undefined,
    receivedFrom: params.get('receivedFrom') ?? undefined,
    receivedTo: params.get('receivedTo') ?? undefined,
    sort: (params.get('sort') as ClaimSortKey | null) ?? 'receivedAt',
    dir: (params.get('dir') as SortDirection | null) ?? 'desc',
  };
  const page = Number(params.get('page') ?? 1);
  const update = (patch: Record<string, string | number | string[] | undefined | null>, keepPage = false) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      const s = Array.isArray(v) ? v.join(',') : v === undefined || v === null ? '' : String(v);
      if (s) next.set(k, s);
      else next.delete(k);
    }
    if (!keepPage) next.delete('page');
    setParams(next, { replace: true });
  };
  return { filters, page, update, policyLabel: params.get('policyLabel') ?? undefined };
}

function toQuery(f: ClaimFilterParams) {
  return {
    state: f.state,
    lossType: f.lossType,
    approverId: f.approverId,
    policyId: f.policyId,
    receivedFrom: f.receivedFrom,
    receivedTo: f.receivedTo,
    sort: f.sort,
    dir: f.dir,
  };
}

export function ClaimsListPage() {
  const { is } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const now = useNow();
  const { filters, page, update, policyLabel } = useFilters();
  const [uploading, setUploading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const query = useQuery({
    queryKey: ['claims', filters, page],
    queryFn: () => api<ClaimListResponse>('/claims', { query: { ...toQuery(filters), page, pageSize: PAGE_SIZE } }),
    placeholderData: keepPreviousData,
  });

  // Any claim in the organisation changed: refresh what's on screen (batched, so a burst is one refetch).
  const refresh = useDebounced(() => void qc.invalidateQueries({ queryKey: ['claims'] }), 500);
  useSocketEvent('claims:changed', refresh);

  const directory = useQuery({ queryKey: ['directory'], queryFn: () => api<ItemsResponse<DirectoryUser>>('/users/directory'), staleTime: 60_000 });
  const approvers = (directory.data?.items ?? []).filter((u) => u.role !== 'handler');

  async function exportCsv() {
    setExporting(true);
    try {
      const { sort, dir, ...rest } = toQuery(filters);
      void sort;
      void dir;
      await api<ClaimExport>('/exports', { method: 'POST', body: rest });
      notifications.show({
        color: 'heron',
        title: 'Export started',
        message: (
          <Text size="sm">
            It runs in the background. <Link to="/exports">Download it from Exports</Link> when it’s ready.
          </Text>
        ),
      });
    } catch (e) {
      notifyError(e, 'Couldn’t start the export');
    } finally {
      setExporting(false);
    }
  }

  const sortBy = (key: ClaimSortKey) => {
    const dir: SortDirection = filters.sort === key && filters.dir === 'desc' ? 'asc' : 'desc';
    update({ sort: key, dir });
  };
  const activeFilters = [filters.state?.length, filters.lossType?.length, filters.approverId, filters.policyId, filters.receivedFrom || filters.receivedTo].filter(Boolean).length;
  const hasFilters = activeFilters > 0;
  const clearFilters = () => update({ state: undefined, lossType: undefined, approverId: undefined, policyId: undefined, policyLabel: undefined, receivedFrom: undefined, receivedTo: undefined });
  const data = query.data;
  const isOverdue = (c: ClaimListItem) => c.state === 'reported' && (c.overdue || now > new Date(c.ackDeadlineAt).getTime());
  const emptyText = hasFilters ? 'No claims match these filters.' : is('adjuster') ? 'Nothing is waiting for your approval.' : 'No claims yet. Upload a claim form to start.';

  return (
    <>
      <PageHeader
        title="Claims"
        description={data ? `${formatNumber(data.total)} ${data.total === 1 ? 'claim' : 'claims'}${hasFilters ? ' match these filters' : ''}` : undefined}
        actions={
          <>
            <Button variant="default" leftSection={<IconFileExport size={16} />} onClick={exportCsv} loading={exporting}>
              Export to CSV
            </Button>
            {is('handler', 'admin') && (
              <Button leftSection={<IconUpload size={16} />} onClick={() => setUploading(true)}>
                Upload claim form
              </Button>
            )}
          </>
        }
      />
      <Card withBorder padding={0} mb="md">
        <div className="filter-head">
          <Button
            hiddenFrom="sm"
            variant="subtle"
            color="dark"
            px={8}
            leftSection={<IconFilter size={16} />}
            rightSection={<IconChevronDown size={14} style={{ transform: filtersOpen ? 'rotate(180deg)' : undefined }} />}
            onClick={() => setFiltersOpen((o) => !o)}
            aria-expanded={filtersOpen}
            aria-controls="claim-filters"
          >
            Filters{activeFilters > 0 ? ` (${activeFilters})` : ''}
          </Button>
          <Group gap={6} visibleFrom="sm">
            <IconFilter size={16} aria-hidden />
            <Text size="sm" fw={650}>Filters</Text>
            {activeFilters > 0 && <Badge size="sm" variant="filled" circle aria-label={`${activeFilters} active`}>{activeFilters}</Badge>}
          </Group>
          {hasFilters && (
            <Button size="xs" variant="subtle" leftSection={<IconX size={14} />} onClick={clearFilters}>
              Clear filters
            </Button>
          )}
        </div>
        <div className="filter-grid" id="claim-filters" data-open={filtersOpen}>
          <MultiSelect
            label="State"
            placeholder={filters.state?.length ? undefined : 'Any state'}
            data={CLAIM_STATES.map((s) => ({ value: s, label: CLAIM_STATE_LABELS[s] }))}
            value={filters.state}
            onChange={(v) => update({ state: v })}
            clearable
          />
          <Select
            label="Approver"
            placeholder="Anyone"
            data={approvers.map((u) => ({ value: String(u.id), label: `${u.name}${u.active ? '' : ' (inactive)'}` }))}
            value={filters.approverId ? String(filters.approverId) : null}
            onChange={(v) => update({ approverId: v })}
            clearable
            searchable
            nothingFoundMessage="No one by that name"
          />
          <MultiSelect
            label="Type of loss"
            placeholder={filters.lossType?.length ? undefined : 'Any type'}
            data={[...LOSS_TYPES]}
            value={filters.lossType}
            onChange={(v) => update({ lossType: v })}
            clearable
          />
          <PolicyPicker
            label="Policy"
            value={filters.policyId ?? null}
            valueLabel={policyLabel}
            onChange={(p) => update({ policyId: p?.id, policyLabel: p ? `${p.policyNumber} ${p.policyholderName}` : undefined })}
          />
          <ReceivedFilter
            from={filters.receivedFrom}
            to={filters.receivedTo}
            onChange={(from, to) => update({ receivedFrom: from, receivedTo: to })}
          />
        </div>
      </Card>

      {query.isError ? (
        <ErrorState error={query.error} onRetry={() => void query.refetch()} />
      ) : (
        <>
          {/* Below laptop width: one card per claim, with a sort control standing in for the column headers. */}
          <Box className="claims-cards-view">
            <Group gap="xs" mb="xs" wrap="nowrap">
              <Select
                aria-label="Sort claims by"
                data={SORTS}
                value={filters.sort ?? 'receivedAt'}
                onChange={(v) => v && update({ sort: v, dir: filters.dir })}
                allowDeselect={false}
                leftSection={<IconArrowsSort size={16} />}
                style={{ flex: 1 }}
              />
              <Button
                variant="default"
                onClick={() => update({ dir: filters.dir === 'asc' ? 'desc' : 'asc' })}
                leftSection={filters.dir === 'asc' ? <IconArrowUp size={16} /> : <IconArrowDown size={16} />}
                aria-label={filters.dir === 'asc' ? 'Ascending order; switch to descending' : 'Descending order; switch to ascending'}
              >
                {filters.dir === 'asc' ? 'Asc' : 'Desc'}
              </Button>
            </Group>
            <div className="claim-cards">
              {query.isPending && Array.from({ length: 5 }, (_, i) => <Skeleton key={i} h={118} radius="md" />)}
              {data?.items.map((c) => (
                <Card key={c.id} withBorder padding="sm" component={Link} to={`/claims/${c.id}`} className="claim-card" data-overdue={isOverdue(c)}>
                  <Group justify="space-between" wrap="nowrap" gap="xs">
                    <Text className="ref" c="heron.8">{c.reference}</Text>
                    <StateBadge state={c.state} />
                  </Group>
                  <Text size="sm" fw={500} mt={6} lineClamp={1}>{c.policyholderName ?? 'Policyholder not known yet'}</Text>
                  <Text size="xs" c="dimmed" lineClamp={1}>{[c.policyNumber ?? 'No policy number', c.lossType].filter(Boolean).join(' · ')}</Text>
                  <Group justify="space-between" align="flex-end" mt="xs" wrap="nowrap" gap="xs">
                    <Box style={{ minWidth: 0 }}>
                      <Text size="xs" c="dimmed">{c.state === 'reported' ? 'Acknowledge by' : 'Received'}</Text>
                      {c.state === 'reported' ? <Deadline at={c.ackDeadlineAt} state={c.state} now={now} /> : <Text size="sm"><When at={c.receivedAt} /></Text>}
                    </Box>
                    <Stack gap={4} align="flex-end">
                      <Text size="sm" fw={650}><Money value={c.amountClaimed} /></Text>
                      {c.priority && <PriorityBadge priority={c.priority} />}
                    </Stack>
                  </Group>
                </Card>
              ))}
              {data && data.items.length === 0 && <Card withBorder className="claim-cards-empty"><Empty>{emptyText}</Empty></Card>}
            </div>
          </Box>

          <Card withBorder padding={0} className="claims-table-view">
            <Table.ScrollContainer minWidth={980}>
              <Table striped={false} horizontalSpacing={8}>
                <Table.Thead>
                  <Table.Tr>
                    <Th sortKey="reference" filters={filters} onSort={sortBy}>Claim</Th>
                    <Th sortKey="state" filters={filters} onSort={sortBy}>State</Th>
                    <Table.Th>Policyholder</Table.Th>
                    <Table.Th>Type of loss</Table.Th>
                    <Th sortKey="amountClaimed" filters={filters} onSort={sortBy} align="right">Claimed</Th>
                    <Th sortKey="priority" filters={filters} onSort={sortBy}>Priority</Th>
                    <Th sortKey="receivedAt" filters={filters} onSort={sortBy}>Received</Th>
                    <Th sortKey="ackDeadlineAt" filters={filters} onSort={sortBy}>Acknowledge by</Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {query.isPending && Array.from({ length: 8 }, (_, i) => (
                    <Table.Tr key={i}>
                      {Array.from({ length: 8 }, (_, j) => <Table.Td key={j}><Skeleton h={14} my={6} w={j === 2 ? 140 : 80} /></Table.Td>)}
                    </Table.Tr>
                  ))}
                  {data?.items.map((c) => (
                    <Table.Tr key={c.id} className="clickable-row" data-overdue={isOverdue(c)} onClick={() => navigate(`/claims/${c.id}`)}>
                      <Table.Td>
                        <Link to={`/claims/${c.id}`} className="ref" onClick={(e) => e.stopPropagation()}>
                          {c.reference}
                        </Link>
                      </Table.Td>
                      <Table.Td><StateBadge state={c.state} /></Table.Td>
                      <Table.Td miw={136} maw={240}>
                        <Text size="sm" lineClamp={2}>{c.policyholderName ?? '—'}</Text>
                        <Text size="xs" c="dimmed">{c.policyNumber ?? 'No policy number'}</Text>
                      </Table.Td>
                      <Table.Td><Text size="sm">{c.lossType ?? '—'}</Text></Table.Td>
                      <Table.Td ta="right"><Money value={c.amountClaimed} /></Table.Td>
                      <Table.Td><PriorityBadge priority={c.priority} /></Table.Td>
                      <Table.Td><Text size="sm"><When at={c.receivedAt} /></Text></Table.Td>
                      <Table.Td>
                        <Deadline at={c.ackDeadlineAt} state={c.state} now={now} />
                        {c.state !== 'reported' && <Text size="xs" c="dimmed">Acknowledged</Text>}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {data && data.items.length === 0 && <Empty>{emptyText}</Empty>}
          </Card>
        </>
      )}
      {data && <Pager page={page} pageSize={PAGE_SIZE} total={data.total} onChange={(p) => update({ page: p }, true)} />}
      {data && filters.receivedFrom && (
        <Text size="xs" c="dimmed" mt={4}>
          Received {formatDate(filters.receivedFrom)} to {formatDate(filters.receivedTo)}: {formatNumber(data.total)} claims.
        </Text>
      )}
      <UploadClaimModal opened={uploading} onClose={() => setUploading(false)} />
    </>
  );
}

function Th({ children, sortKey, filters, onSort, align }: { children: string; sortKey: ClaimSortKey; filters: ClaimFilterParams; onSort: (k: ClaimSortKey) => void; align?: 'right' }) {
  const active = filters.sort === sortKey;
  const Icon = !active ? IconSelector : filters.dir === 'asc' ? IconArrowUp : IconArrowDown;
  return (
    <Table.Th ta={align} aria-sort={active ? (filters.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <UnstyledButton onClick={() => onSort(sortKey)} style={{ fontWeight: 650, fontSize: 13, color: 'inherit' }}>
        <Group gap={4} wrap="nowrap" justify={align === 'right' ? 'flex-end' : undefined}>
          {children}
          <Icon size={14} opacity={active ? 1 : 0.4} />
        </Group>
      </UnstyledButton>
    </Table.Th>
  );
}

/**
 * The "Received" date range. The picker must hold the first date while the second is chosen, so the
 * half-picked range lives here; only a complete range (or none) goes into the URL and the query.
 */
function ReceivedFilter({ from, to, onChange }: { from?: string; to?: string; onChange: (from?: string, to?: string) => void }) {
  const [range, setRange] = useState<[string | null, string | null]>([from ?? null, to ?? null]);
  // Follow the URL when it changes from elsewhere: "Clear filters", back and forward.
  useEffect(() => setRange([from ?? null, to ?? null]), [from, to]);
  return (
    <DatePickerInput
      type="range"
      label="Received"
      placeholder="Any date"
      valueFormat="D MMM YYYY"
      value={range}
      onChange={(next) => {
        setRange(next);
        if ((next[0] && next[1]) || (!next[0] && !next[1])) onChange(next[0] ?? undefined, next[1] ?? undefined);
      }}
      clearable
    />
  );
}

/** Searches the organisation's policies by number or policyholder name. */
export function PolicyPicker({
  label, value, valueLabel, onChange, w, description, required,
}: {
  label: string;
  value: number | null;
  valueLabel?: string;
  onChange: (p: Policy | null) => void;
  w?: number | string;
  description?: string;
  required?: boolean;
}) {
  const [search, setSearch] = useState('');
  const [debounced] = useDebouncedValue(search, 250);
  const results = useQuery({
    queryKey: ['policies', 'search', debounced],
    queryFn: () => api<PolicyListResponse>('/policies', { query: { q: debounced || undefined, pageSize: 20 } }),
    staleTime: 30_000,
  });
  const options = useMemo(() => {
    const items = results.data?.items ?? [];
    const opts = items.map((p) => ({ value: String(p.id), label: `${p.policyNumber} ${p.policyholderName}`, policy: p }));
    if (value && valueLabel && !opts.some((o) => o.value === String(value))) opts.unshift({ value: String(value), label: valueLabel, policy: undefined as unknown as Policy });
    return opts;
  }, [results.data, value, valueLabel]);
  return (
    <Select
      label={label}
      description={description}
      required={required}
      placeholder="Search number or name"
      searchable
      clearable
      w={w}
      data={options.map(({ value: v, label: l }) => ({ value: v, label: l }))}
      value={value ? String(value) : null}
      searchValue={search}
      onSearchChange={setSearch}
      filter={({ options: o }) => o}
      // "HM-1004211 Helen Marsh" needs more room than a narrow filter column: let the list grow past the input.
      comboboxProps={{ ...combobox, width: 'max-content', position: 'bottom-start', styles: { dropdown: { minWidth: 240, maxWidth: 'min(360px, calc(100vw - 24px))' } } }}
      nothingFoundMessage={results.isFetching ? 'Searching…' : 'No matching policy'}
      onChange={(v) => {
        if (!v) return onChange(null);
        const found = options.find((o) => o.value === v)?.policy;
        if (found) onChange(found);
      }}
    />
  );
}
