import { ActionIcon, Badge, Button, Card, Group, Loader, Stack, Switch, Text, Tooltip } from '@mantine/core';
import { modals } from '@mantine/modals';
import { IconArrowDown, IconArrowUp, IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api/client';
import type { ItemsResponse, Rule } from '../../api/types';
import { ErrorState, PageHeader, PriorityBadge } from '../../components/common';
import { notifyDone, notifyError } from '../../lib/errors';
import { useSession } from '../../lib/session';
import { conditionText } from './ruleText';

const GROUP: Record<string, string> = { adjusters: 'any Adjuster', admins: 'any Admin', users: 'named people' };

export function outcomeText(r: Pick<Rule, 'outcome' | 'approvalsRequired' | 'approverGroup' | 'approverUsers' | 'denyReason'>): string {
  if (r.outcome === 'auto_deny') return `Deny automatically: ${r.denyReason}`;
  const n = r.approvalsRequired ?? 1;
  const who = r.approverGroup === 'users' ? r.approverUsers.map((u) => u.name).join(', ') : GROUP[r.approverGroup ?? 'adjusters'];
  return `Needs ${n} approval${n === 1 ? '' : 's'} from ${who}`;
}

export function RulesPage() {
  const qc = useQueryClient();
  const { currency } = useSession();
  const q = useQuery({ queryKey: ['rules'], queryFn: () => api<ItemsResponse<Rule>>('/rules') });
  const [busy, setBusy] = useState(false);
  const rules = q.data?.items ?? [];

  async function move(index: number, by: -1 | 1) {
    const ids = rules.map((r) => r.id);
    const [id] = ids.splice(index, 1);
    ids.splice(index + by, 0, id!);
    setBusy(true);
    try {
      const res = await api<ItemsResponse<Rule>>('/rules/reorder', { method: 'POST', body: { ids } });
      qc.setQueryData(['rules'], res);
    } catch (e) {
      notifyError(e);
      await qc.invalidateQueries({ queryKey: ['rules'] });
    } finally {
      setBusy(false);
    }
  }
  async function toggle(r: Rule, enabled: boolean) {
    try {
      await api(`/rules/${r.id}`, { method: 'PATCH', body: { enabled } });
      await qc.invalidateQueries({ queryKey: ['rules'] });
      notifyDone(enabled ? `“${r.name}” is on.` : `“${r.name}” is off. It’s skipped when claims are checked.`);
    } catch (e) {
      notifyError(e);
    }
  }
  function remove(r: Rule) {
    modals.openConfirmModal({
      title: `Delete “${r.name}”?`,
      children: <Text size="sm">Claims already decided by it keep their approvals. New claims won’t be checked against it.</Text>,
      labels: { confirm: 'Delete rule', cancel: 'Keep rule' },
      confirmProps: { color: 'brick' },
      onConfirm: async () => {
        try {
          await api(`/rules/${r.id}`, { method: 'DELETE' });
          await qc.invalidateQueries({ queryKey: ['rules'] });
          notifyDone('Rule deleted.');
        } catch (e) {
          notifyError(e);
        }
      },
    });
  }

  return (
    <>
      <PageHeader
        title="Approval rules"
        description="When a claim is acknowledged, or comes back from Information requested, Heron checks these rules from the top. The first rule that’s on and matches decides who must approve. If none match, one approval from any Adjuster is needed, at Normal priority."
        actions={<Button component={Link} to="/rules/new" leftSection={<IconPlus size={16} />}>Add rule</Button>}
      />
      {q.isError && <ErrorState error={q.error} onRetry={() => void q.refetch()} />}
      {q.isPending && <Loader size="sm" />}
      <Stack gap="sm">
        {rules.map((r, i) => (
          <Card key={r.id} withBorder padding="md" style={{ opacity: r.enabled ? 1 : 0.6 }}>
            <Group align="flex-start" wrap="nowrap" gap="md">
              <Stack gap={2} align="center">
                <Tooltip label="Check earlier"><ActionIcon variant="subtle" aria-label={`Move ${r.name} up`} disabled={i === 0 || busy} onClick={() => void move(i, -1)}><IconArrowUp size={16} /></ActionIcon></Tooltip>
                <Text size="sm" fw={700} className="num" aria-label="Position">{i + 1}</Text>
                <Tooltip label="Check later"><ActionIcon variant="subtle" aria-label={`Move ${r.name} down`} disabled={i === rules.length - 1 || busy} onClick={() => void move(i, 1)}><IconArrowDown size={16} /></ActionIcon></Tooltip>
              </Stack>
              <Stack gap={6} style={{ flex: 1, minWidth: 0 }}>
                <Group gap="xs">
                  <Text fw={650}>{r.name}</Text>
                  {!r.enabled && <Badge color="gray" variant="outline">Off</Badge>}
                  {r.outcome === 'auto_deny' ? <Badge color="brick" variant="light">Denies</Badge> : <PriorityBadge priority={r.priority} />}
                </Group>
                <Text size="sm">
                  When {r.conditions.map((c) => conditionText(c, currency)).join(r.combinator === 'AND' ? ', and ' : ', or ')}
                </Text>
                <Text size="sm" c="dimmed">{outcomeText(r)}</Text>
              </Stack>
              <Group gap="xs" wrap="nowrap">
                <Switch aria-label={`${r.name} on`} checked={r.enabled} onChange={(e) => void toggle(r, e.currentTarget.checked)} />
                <Button size="xs" variant="default" component={Link} to={`/rules/${r.id}`}>Edit</Button>
                <Button size="xs" variant="subtle" color="brick" onClick={() => remove(r)}>Delete</Button>
              </Group>
            </Group>
          </Card>
        ))}
        {q.data && (
          <Card withBorder padding="md" bg="gray.0">
            <Group gap="md" wrap="nowrap">
              <Text size="sm" fw={700} w={28} ta="center">—</Text>
              <Stack gap={2}>
                <Text fw={650}>Default rule</Text>
                <Text size="sm" c="dimmed">When no rule above matches: needs 1 approval from any Adjuster, Normal priority.</Text>
              </Stack>
            </Group>
          </Card>
        )}
      </Stack>
    </>
  );
}
