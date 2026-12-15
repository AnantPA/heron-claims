import { Box, Button, Card, Group, Loader, SegmentedControl, SimpleGrid, Stack, Table, Text, Title, Tooltip } from '@mantine/core';
import { DatePickerInput } from '@mantine/dates';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { CLAIM_STATE_LABELS, type Reports } from '../../api/types';
import { ErrorState, PageHeader } from '../../components/common';
import { formatDate, formatMoney, formatNumber, todayIn } from '../../lib/format';
import { useSession } from '../../lib/session';

const BAR = 'var(--mantine-color-heron-6)';
const BAR_HOVER = 'var(--mantine-color-heron-8)';

function monthLabel(ym: string, withYear = true) {
  const [y, m] = ym.split('-').map(Number);
  return new Intl.DateTimeFormat('en-GB', { month: 'short', year: withYear ? '2-digit' : undefined, timeZone: 'UTC' }).format(Date.UTC(y!, m! - 1, 1));
}

/** Horizontal bars for counts per category: one hue, value in text ink at the bar's end. */
function CategoryBars({ rows, caption }: { rows: Array<{ label: string; value: number }>; caption: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <Stack gap={6} role="table" aria-label={caption}>
      {rows.map((r) => (
        <Tooltip key={r.label} label={`${r.label}: ${formatNumber(r.value)} (${total ? Math.round((r.value / total) * 100) : 0}%)`} position="top-start" openDelay={80}>
          <Group gap="sm" wrap="nowrap" role="row" className="bar-row">
            <Text size="sm" w={{ base: 112, sm: 170 }} ta="right" role="rowheader" truncate style={{ flexShrink: 0 }}>{r.label}</Text>
            <Box style={{ flex: 1, height: 18, position: 'relative' }} role="cell">
              <Box
                style={{
                  position: 'absolute', left: 0, top: 3, bottom: 3, width: `${(r.value / max) * 100}%`, minWidth: r.value ? 2 : 0,
                  background: BAR, borderRadius: '0 4px 4px 0',
                }}
              />
            </Box>
            <Text size="sm" w={{ base: 52, sm: 72 }} className="num" role="cell" style={{ flexShrink: 0 }}>{formatNumber(r.value)}</Text>
          </Group>
        </Tooltip>
      ))}
    </Stack>
  );
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

/** Monthly columns on one axis, recessive gridlines, a tooltip per month. */
function MonthColumns({
  points, format, max: fixedMax, caption,
}: {
  points: Array<{ month: string; value: number | null; tip: string }>;
  format: (n: number) => string;
  max?: number;
  caption: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return <Text size="sm" c="dimmed">Nothing in this period.</Text>;
  const max = fixedMax ?? niceMax(Math.max(0, ...points.map((p) => p.value ?? 0)));
  const ticks = [0, 0.5, 1].map((f) => f * max);
  const every = Math.ceil(points.length / 12);
  return (
    <Box aria-label={caption} role="img">
      <Group gap={8} align="stretch" wrap="nowrap">
        <Stack justify="space-between" h={180} style={{ flexShrink: 0 }}>
          {[...ticks].reverse().map((t) => <Text key={t} size="xs" c="dimmed" className="num" ta="right" lh={1}>{format(t)}</Text>)}
        </Stack>
        <Box style={{ flex: 1, minWidth: 0 }}>
          <Box h={180} pos="relative" style={{ borderBottom: '1px solid var(--heron-line)' }}>
            {ticks.slice(1).map((t) => (
              <Box key={t} pos="absolute" left={0} right={0} style={{ bottom: `${(t / max) * 100}%`, borderTop: '1px dashed #e3e8e6' }} />
            ))}
            <Group gap={2} h="100%" align="flex-end" wrap="nowrap" pos="relative">
              {points.map((p, i) => (
                <Tooltip key={p.month} label={p.tip} opened={hover === i} withinPortal position="top">
                  <Box
                    h="100%"
                    style={{ flex: 1, display: 'flex', alignItems: 'flex-end', cursor: 'default' }}
                    onMouseEnter={() => setHover(i)}
                    onMouseLeave={() => setHover(null)}
                    onFocus={() => setHover(i)}
                    onBlur={() => setHover(null)}
                    tabIndex={0}
                    aria-label={p.tip}
                  >
                    <Box
                      w="100%"
                      maw={28}
                      mx="auto"
                      style={{
                        height: `${p.value === null ? 0 : Math.max(p.value > 0 ? 1 : 0, (p.value / max) * 100)}%`,
                        background: hover === i ? BAR_HOVER : BAR,
                        borderRadius: '4px 4px 0 0',
                      }}
                    />
                  </Box>
                </Tooltip>
              ))}
            </Group>
          </Box>
          <Group gap={2} wrap="nowrap" mt={4}>
            {points.map((p, i) => (
              <Text key={p.month} size="xs" c="dimmed" ta="center" style={{ flex: 1, whiteSpace: 'nowrap', overflow: 'visible' }}>
                {i % every === 0 ? monthLabel(p.month) : ''}
              </Text>
            ))}
          </Group>
        </Box>
      </Group>
    </Box>
  );
}

/** A calendar date ('YYYY-MM-DD') moved by whole days. */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + days)).toISOString().slice(0, 10);
}

export function ReportsPage() {
  const { org } = useSession();
  const [range, setRange] = useState<[string | null, string | null]>([null, null]);
  const [applied, setApplied] = useState<{ from?: string; to?: string }>({});
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const q = useQuery({
    queryKey: ['reports', applied],
    queryFn: () => api<Reports>('/reports', { query: applied }),
    placeholderData: keepPreviousData,
  });
  const r = q.data;
  const money = (n: number | string) => formatMoney(n, r?.currency ?? 'GBP');
  const compactMoney = (n: number) =>
    new Intl.NumberFormat('en-GB', { style: 'currency', currency: r?.currency ?? 'GBP', currencyDisplay: 'narrowSymbol', notation: 'compact', maximumFractionDigits: 1 }).format(n);

  return (
    <>
      <PageHeader title="Reports" description="Claims received in the chosen period, by when they arrived. Payments are counted by payment date." />
      <Card withBorder padding="sm" mb="md">
        <Group gap="sm" align="flex-end" wrap="wrap">
          <DatePickerInput
            type="range"
            label="Period"
            placeholder="All time"
            valueFormat="D MMM YYYY"
            value={range}
            onChange={(v) => {
              setRange(v);
              if ((v[0] && v[1]) || (!v[0] && !v[1])) setApplied({ from: v[0] ?? undefined, to: v[1] ?? undefined });
            }}
            clearable
            w={{ base: '100%', xs: 280 }}
          />
          {[
            ['Last 30 days', 30],
            ['Last 12 months', 365],
          ].map(([label, days]) => (
            <Button
              key={label as string}
              variant="default"
              size="sm"
              onClick={() => {
                // Claims are dated in the organisation's timezone, so "today" is today there (not the UTC date).
                const to = todayIn(org.timezone);
                const from = addDays(to, -(days as number));
                setRange([from, to]);
                setApplied({ from, to });
              }}
            >
              {label}
            </Button>
          ))}
          {q.isFetching && <Loader size="xs" mb={10} />}
        </Group>
      </Card>

      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.isPending && <Loader />}
      {r && (
        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, md: 3 }} spacing="md">
            <Card withBorder>
              <Text size="sm" c="dimmed">Average time from received to settled</Text>
              <Text fz={40} fw={700} lh={1.1} className="num" mt={4}>
                {r.avgDaysToSettle.days === null ? '—' : `${r.avgDaysToSettle.days.toLocaleString('en-GB')} days`}
              </Text>
              <Text size="sm" c="dimmed" mt={4}>
                {r.avgDaysToSettle.claims ? `Over ${formatNumber(r.avgDaysToSettle.claims)} claims settled in this period` : 'No claims settled in this period'}
              </Text>
            </Card>
            <Card withBorder>
              <Text size="sm" c="dimmed">Claims received</Text>
              <Text fz={40} fw={700} lh={1.1} className="num" mt={4}>{formatNumber(r.byState.reduce((s, x) => s + x.count, 0))}</Text>
              <Text size="sm" c="dimmed" mt={4}>{r.range.from || r.range.to ? `${formatDate(r.range.from)} to ${formatDate(r.range.to)}` : 'All time'}</Text>
            </Card>
            <Card withBorder>
              <Text size="sm" c="dimmed">Acknowledged on time</Text>
              {(() => {
                const on = r.ackOnTimeByMonth.reduce((s, m) => s + m.onTime, 0);
                const late = r.ackOnTimeByMonth.reduce((s, m) => s + m.late, 0);
                return (
                  <>
                    <Text fz={40} fw={700} lh={1.1} className="num" mt={4}>{on + late ? `${Math.round((on / (on + late)) * 1000) / 10}%` : '—'}</Text>
                    <Text size="sm" c="dimmed" mt={4}>{formatNumber(on)} on time, {formatNumber(late)} late</Text>
                  </>
                );
              })()}
            </Card>
          </SimpleGrid>

          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            <Card withBorder>
              <Title order={3} fz="md" mb="sm">Claims by state</Title>
              <CategoryBars caption="Claims by state" rows={r.byState.map((s) => ({ label: CLAIM_STATE_LABELS[s.state], value: s.count }))} />
            </Card>
            <Card withBorder>
              <Title order={3} fz="md" mb="sm">Claims by type of loss</Title>
              <CategoryBars caption="Claims by type of loss" rows={r.byLossType.map((s) => ({ label: s.lossType ?? 'Not known yet', value: s.count }))} />
            </Card>
          </SimpleGrid>

          <Card withBorder>
            <Group justify="space-between" mb="sm">
              <Title order={3} fz="md">Month by month</Title>
              <SegmentedControl size="xs" value={view} onChange={(v) => setView(v as 'chart' | 'table')} data={[{ value: 'chart', label: 'Charts' }, { value: 'table', label: 'Table' }]} />
            </Group>
            {view === 'chart' ? (
              <SimpleGrid cols={{ base: 1, lg: 3 }} spacing="xl">
                <Stack gap="xs">
                  <Text size="sm" fw={600}>Share acknowledged on time</Text>
                  <MonthColumns
                    caption="Share of claims acknowledged on time per month"
                    max={1}
                    format={(n) => `${Math.round(n * 100)}%`}
                    points={r.ackOnTimeByMonth.map((m) => ({
                      month: m.month,
                      value: m.share,
                      tip: `${monthLabel(m.month)}: ${m.share === null ? 'none due yet' : `${Math.round(m.share * 1000) / 10}% on time`} (${formatNumber(m.onTime)} on time, ${formatNumber(m.late)} late${m.notYetDue ? `, ${formatNumber(m.notYetDue)} not yet due` : ''})`,
                    }))}
                  />
                </Stack>
                <Stack gap="xs">
                  <Text size="sm" fw={600}>Paid</Text>
                  <MonthColumns
                    caption="Total paid per month"
                    format={compactMoney}
                    points={r.paymentsByMonth.map((m) => ({ month: m.month, value: Number(m.paid), tip: `${monthLabel(m.month)}: ${money(m.paid)} paid` }))}
                  />
                </Stack>
                <Stack gap="xs">
                  <Text size="sm" fw={600}>Still payable at month end</Text>
                  <MonthColumns
                    caption="Total still payable on approved claims at the end of each month"
                    format={compactMoney}
                    points={r.paymentsByMonth.map((m) => ({ month: m.month, value: Number(m.outstanding), tip: `${monthLabel(m.month)}: ${money(m.outstanding)} approved but not yet paid` }))}
                  />
                </Stack>
              </SimpleGrid>
            ) : (
              <Table.ScrollContainer minWidth={760}>
                <Table striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Month</Table.Th>
                      <Table.Th ta="right">On time</Table.Th>
                      <Table.Th ta="right">Late</Table.Th>
                      <Table.Th ta="right">Not yet due</Table.Th>
                      <Table.Th ta="right">Share on time</Table.Th>
                      <Table.Th ta="right">Approved</Table.Th>
                      <Table.Th ta="right">Payable on approval</Table.Th>
                      <Table.Th ta="right">Paid</Table.Th>
                      <Table.Th ta="right">Still payable</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {[...new Set([...r.ackOnTimeByMonth.map((m) => m.month), ...r.paymentsByMonth.map((m) => m.month)])].sort().map((month) => {
                      const a = r.ackOnTimeByMonth.find((m) => m.month === month);
                      const p = r.paymentsByMonth.find((m) => m.month === month);
                      return (
                        <Table.Tr key={month} className="num">
                          <Table.Td>{monthLabel(month)}</Table.Td>
                          <Table.Td ta="right">{a ? formatNumber(a.onTime) : '—'}</Table.Td>
                          <Table.Td ta="right">{a ? formatNumber(a.late) : '—'}</Table.Td>
                          <Table.Td ta="right">{a ? formatNumber(a.notYetDue) : '—'}</Table.Td>
                          <Table.Td ta="right">{a?.share === null || !a ? '—' : `${Math.round(a.share * 1000) / 10}%`}</Table.Td>
                          <Table.Td ta="right">{p ? formatNumber(p.approvedCount) : '—'}</Table.Td>
                          <Table.Td ta="right">{p ? money(p.approvedPayable) : '—'}</Table.Td>
                          <Table.Td ta="right">{p ? money(p.paid) : '—'}</Table.Td>
                          <Table.Td ta="right">{p ? money(p.outstanding) : '—'}</Table.Td>
                        </Table.Tr>
                      );
                    })}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </Card>
        </Stack>
      )}
    </>
  );
}
