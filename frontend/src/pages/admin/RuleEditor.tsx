import {
  ActionIcon, Alert, Button, Card, Group, Loader, MultiSelect, NumberInput, SegmentedControl, Select, Stack, Switch, Table, TagsInput, Text, Textarea, TextInput, Title,
} from '@mantine/core';
import { IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api } from '../../api/client';
import {
  COVER_TYPES, LOSS_TYPES, NUMERIC_RULE_FIELDS, PRIORITIES, RULE_FIELDS, RULE_OPERATORS,
  type ApproverGroup, type DirectoryUser, type ItemsResponse, type Priority, type Rule, type RuleCombinator, type RuleField, type RuleOperator,
  type RuleOutcome, type RulePreviewResponse,
} from '../../api/types';
import { ErrorState, Money, PageHeader, StateBadge, When } from '../../components/common';
import { errorMessage, notifyDone } from '../../lib/errors';
import { formatNumber } from '../../lib/format';
import { FIELD_LABEL, OPERATOR_LABEL } from './ruleText';

interface Draft {
  field: RuleField;
  operator: RuleOperator;
  value: string; // single value
  values: string[]; // for "is one of"
}

const blank = (): Draft => ({ field: 'amount_claimed', operator: 'greater_than', value: '', values: [] });

function choicesFor(field: RuleField): string[] | null {
  if (field === 'loss_type') return [...LOSS_TYPES];
  if (field === 'cover_type') return [...COVER_TYPES];
  return null;
}

function toCondition(d: Draft) {
  const numeric = NUMERIC_RULE_FIELDS.includes(d.field);
  const conv = (v: string) => (numeric ? (d.field === 'days_from_incident' ? Number(v) : v) : v);
  return { field: d.field, operator: d.operator, value: d.operator === 'in' ? d.values.map(conv) : conv(d.value) };
}

function fromRule(r: Rule): Draft[] {
  return r.conditions.map((c) => ({
    field: c.field,
    operator: c.operator,
    value: Array.isArray(c.value) ? '' : String(c.value),
    values: Array.isArray(c.value) ? c.value.map(String) : [],
  }));
}

export function RuleEditorPage() {
  const params = useParams();
  const id = params.id ? Number(params.id) : null;
  const existing = useQuery({ queryKey: ['rule', id], queryFn: () => api<Rule>(`/rules/${id}`), enabled: id !== null });
  if (id !== null && existing.isPending) return <Loader />;
  if (id !== null && existing.isError) return <ErrorState error={existing.error} onRetry={() => void existing.refetch()} />;
  return <Editor rule={existing.data ?? null} key={existing.data?.updatedAt ?? 'new'} />;
}

function Editor({ rule }: { rule: Rule | null }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(rule?.name ?? '');
  const [enabled, setEnabled] = useState(rule?.enabled ?? true);
  const [combinator, setCombinator] = useState<RuleCombinator>(rule?.combinator ?? 'AND');
  const [conditions, setConditions] = useState<Draft[]>(rule ? fromRule(rule) : [blank()]);
  const [outcome, setOutcome] = useState<RuleOutcome>(rule?.outcome ?? 'require_approval');
  const [approvals, setApprovals] = useState(String(rule?.approvalsRequired ?? 1));
  const [group, setGroup] = useState<ApproverGroup>(rule?.approverGroup ?? 'adjusters');
  const [userIds, setUserIds] = useState<string[]>(rule?.approverUsers.map((u) => String(u.id)) ?? []);
  const [priority, setPriority] = useState<Priority>(rule?.priority ?? 'Normal');
  const [denyReason, setDenyReason] = useState(rule?.denyReason ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [preview, setPreview] = useState<RulePreviewResponse | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);

  const directory = useQuery({ queryKey: ['directory'], queryFn: () => api<ItemsResponse<DirectoryUser>>('/users/directory'), staleTime: 60_000 });
  const approvers = (directory.data?.items ?? []).filter((u) => u.role !== 'handler' && (u.active || userIds.includes(String(u.id))));

  // A changed draft makes an old preview misleading.
  useEffect(() => setPreview(null), [conditions, combinator]);

  const update = (i: number, patch: Partial<Draft>) =>
    setConditions((cs) =>
      cs.map((c, j) => {
        if (j !== i) return c;
        const next = { ...c, ...patch };
        if (patch.field && patch.field !== c.field) {
          next.value = '';
          next.values = [];
          if (!NUMERIC_RULE_FIELDS.includes(patch.field) && (next.operator === 'greater_than' || next.operator === 'less_than')) next.operator = 'equals';
        }
        return next;
      }),
    );

  async function runPreview() {
    setPreviewing(true);
    setPreviewError(null);
    try {
      setPreview(await api<RulePreviewResponse>('/rules/preview', { method: 'POST', body: { combinator, conditions: conditions.map(toCondition) } }));
    } catch (e) {
      setPreviewError(errorMessage(e));
    } finally {
      setPreviewing(false);
    }
  }

  async function save() {
    setSaving(true);
    setError(null);
    const body = {
      name: name.trim(),
      enabled,
      combinator,
      conditions: conditions.map(toCondition),
      outcome,
      ...(outcome === 'auto_deny'
        ? { denyReason: denyReason.trim() }
        : { approvalsRequired: Number(approvals), approverGroup: group, priority, approverUserIds: group === 'users' ? userIds.map(Number) : [] }),
    };
    try {
      await api(rule ? `/rules/${rule.id}` : '/rules', { method: rule ? 'PUT' : 'POST', body });
      await qc.invalidateQueries({ queryKey: ['rules'] });
      await qc.invalidateQueries({ queryKey: ['rule'] });
      notifyDone(rule ? 'Rule saved.' : 'Rule added at the bottom of the list. Move it up if it should be checked earlier.');
      navigate('/rules');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }

  const n = Number(approvals);
  return (
    <>
      <PageHeader title={rule ? `Edit rule “${rule.name}”` : 'Add an approval rule'} actions={<Button variant="default" component={Link} to="/rules">Back to rules</Button>} />
      <Stack gap="md" maw={980}>
        <Card withBorder>
          <Group align="flex-end" gap="md" wrap="wrap">
            <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={120} w={{ base: '100%', sm: 360 }} placeholder="e.g. Large theft claims" />
            <Switch label="Rule is on" checked={enabled} onChange={(e) => setEnabled(e.currentTarget.checked)} mb={6} />
          </Group>
        </Card>

        <Card withBorder>
          <Group justify="space-between" mb="sm" wrap="wrap">
            <Title order={3} fz="lg">When</Title>
            <Group gap="xs">
              <Text size="sm">Match</Text>
              <SegmentedControl size="xs" value={combinator} onChange={(v) => setCombinator(v as RuleCombinator)} data={[{ value: 'AND', label: 'all conditions' }, { value: 'OR', label: 'any condition' }]} />
            </Group>
          </Group>
          <Stack gap="xs">
            {conditions.map((c, i) => {
              const choices = choicesFor(c.field);
              const numeric = NUMERIC_RULE_FIELDS.includes(c.field);
              const ops = RULE_OPERATORS.filter((o) => numeric || (o !== 'greater_than' && o !== 'less_than'));
              return (
                <Group key={i} gap="xs" align="flex-start" wrap="wrap">
                  <Text size="sm" w={36} pt={8} c="dimmed">{i === 0 ? 'If' : combinator === 'AND' ? 'and' : 'or'}</Text>
                  <Select aria-label="Field" data={RULE_FIELDS.map((f) => ({ value: f, label: FIELD_LABEL[f] }))} value={c.field} onChange={(v) => v && update(i, { field: v as RuleField })} allowDeselect={false} w={{ base: '100%', sm: 230 }} />
                  <Select aria-label="Operator" data={ops.map((o) => ({ value: o, label: OPERATOR_LABEL[o] }))} value={c.operator} onChange={(v) => v && update(i, { operator: v as RuleOperator })} allowDeselect={false} w={{ base: '100%', sm: 170 }} />
                  {c.operator === 'in' ? (
                    choices ? (
                      <MultiSelect aria-label="Values" data={choices} value={c.values} onChange={(v) => update(i, { values: v })} w={{ base: '100%', sm: 300 }} placeholder="Choose one or more" />
                    ) : (
                      <TagsInput aria-label="Values" value={c.values} onChange={(v) => update(i, { values: v.filter((x) => /^\d+(\.\d{1,2})?$/.test(x)) })} w={{ base: '100%', sm: 300 }} placeholder={c.field === 'amount_claimed' ? 'Type an amount, press Enter' : 'Type a number of days, press Enter'} />
                    )
                  ) : choices ? (
                    <Select aria-label="Value" data={choices} value={c.value || null} onChange={(v) => update(i, { value: v ?? '' })} w={{ base: '100%', sm: 300 }} />
                  ) : (
                    <NumberInput
                      aria-label="Value"
                      value={c.value}
                      onChange={(v) => update(i, { value: String(v) })}
                      min={0}
                      decimalScale={c.field === 'amount_claimed' ? 2 : 0}
                      allowDecimal={c.field === 'amount_claimed'}
                      thousandSeparator=","
                      suffix={c.field === 'days_from_incident' ? ' days' : undefined}
                      hideControls
                      w={{ base: '100%', sm: 300 }}
                    />
                  )}
                  <ActionIcon variant="subtle" color="gray" mt={4} aria-label="Remove condition" disabled={conditions.length === 1} onClick={() => setConditions((cs) => cs.filter((_, j) => j !== i))}>
                    <IconTrash size={16} />
                  </ActionIcon>
                </Group>
              );
            })}
            <Group>
              <Button size="xs" variant="subtle" leftSection={<IconPlus size={14} />} onClick={() => setConditions((cs) => [...cs, blank()])} disabled={conditions.length >= 20}>Add condition</Button>
            </Group>
          </Stack>
        </Card>

        <Card withBorder>
          <Title order={3} fz="lg" mb="sm">Then</Title>
          <SegmentedControl mb="md" value={outcome} onChange={(v) => setOutcome(v as RuleOutcome)} data={[{ value: 'require_approval', label: 'Require approvals' }, { value: 'auto_deny', label: 'Deny automatically' }]} />
          {outcome === 'auto_deny' ? (
            <Textarea label="Reason given for the denial" description="Shown on the claim and sent to the partner systems." value={denyReason} onChange={(e) => setDenyReason(e.currentTarget.value)} maxLength={500} autosize minRows={2} />
          ) : (
            <Stack gap="sm">
              <Group gap="md" align="flex-end" wrap="wrap">
                <Stack gap={4}>
                  <Text size="sm" fw={500}>Approvals needed</Text>
                  <SegmentedControl value={approvals} onChange={setApprovals} data={['1', '2', '3']} />
                </Stack>
                <Select
                  label="From"
                  data={[{ value: 'adjusters', label: 'Any Adjuster' }, { value: 'admins', label: 'Any Admin' }, { value: 'users', label: 'Named people' }]}
                  value={group}
                  onChange={(v) => v && setGroup(v as ApproverGroup)}
                  allowDeselect={false}
                  w={200}
                />
                <Select label="Priority" data={[...PRIORITIES]} value={priority} onChange={(v) => v && setPriority(v as Priority)} allowDeselect={false} w={150} />
              </Group>
              {group === 'users' && (
                <MultiSelect
                  label="Named approvers"
                  description={`Adjusters or Admins. Each approval must come from a different person, so name at least ${n}.`}
                  data={approvers.map((u) => ({ value: String(u.id), label: `${u.name} (${u.role === 'admin' ? 'Admin' : 'Adjuster'})` }))}
                  value={userIds}
                  onChange={setUserIds}
                  searchable
                  maw={560}
                  error={userIds.length > 0 && userIds.length < n ? `Name at least ${n}` : undefined}
                />
              )}
            </Stack>
          )}
        </Card>

        {error && <Alert color="brick">{error}</Alert>}
        <Group justify="space-between">
          <Button variant="default" onClick={runPreview} loading={previewing}>Preview matching claims</Button>
          <Button onClick={save} loading={saving} disabled={!name.trim()}>{rule ? 'Save rule' : 'Add rule'}</Button>
        </Group>

        {previewError && <Alert color="amber" title="Can’t preview yet">{previewError}</Alert>}
        {preview && (
          <Card withBorder>
            <Text fw={650} mb="xs">
              {preview.total === 0 ? 'No existing claims match these conditions.' : preview.total === 1 ? '1 existing claim matches these conditions.' : `${formatNumber(preview.total)} existing claims match these conditions.`}
            </Text>
            <Text size="xs" c="dimmed" mb="sm">
              This counts claims of any state, ignoring the order of rules. A rule only decides claims when they’re acknowledged or come back from Information requested.
              {preview.total > preview.matches.length ? ` Showing the ${preview.matches.length} most recently received.` : ''}
            </Text>
            {preview.matches.length > 0 && (
              <Table.ScrollContainer minWidth={640}>
                <Table className="stack-table">
                  <Table.Thead><Table.Tr><Table.Th>Claim</Table.Th><Table.Th>State</Table.Th><Table.Th>Type of loss</Table.Th><Table.Th ta="right">Claimed</Table.Th><Table.Th>Received</Table.Th></Table.Tr></Table.Thead>
                  <Table.Tbody>
                    {preview.matches.map((c) => (
                      <Table.Tr key={c.id}>
                        <Table.Td data-primary><Link to={`/claims/${c.id}`} className="ref">{c.reference}</Link></Table.Td>
                        <Table.Td data-label="State"><StateBadge state={c.state} /></Table.Td>
                        <Table.Td data-label="Type of loss">{c.lossType ?? '—'}</Table.Td>
                        <Table.Td data-label="Claimed" ta="right"><Money value={c.amountClaimed} /></Table.Td>
                        <Table.Td data-label="Received"><When at={c.receivedAt} /></Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
          </Card>
        )}
      </Stack>
    </>
  );
}
