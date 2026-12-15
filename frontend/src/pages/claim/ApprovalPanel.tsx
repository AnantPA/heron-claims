import { Alert, Badge, Button, Card, Group, List, Modal, MultiSelect, NumberInput, Stack, Text, Textarea, Title } from '@mantine/core';
import { IconCheck, IconMessageQuestion, IconUserShare, IconX } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import type { ApproverGroup, DirectoryUser, ItemsResponse } from '../../api/types';
import { Money, PriorityBadge, When } from '../../components/common';
import { formatMoney } from '../../lib/format';
import { useSession } from '../../lib/session';
import { useClaim, useFormVersion } from './context';

const GROUP_TEXT: Record<ApproverGroup, string> = { adjusters: 'any Adjuster', admins: 'any Admin', users: 'the people named' };

export function ApprovalPanel() {
  const { claim, can, mutate } = useClaim();
  const { currency } = useSession();
  const [dialog, setDialog] = useState<'deny' | 'question' | 'reassign' | null>(null);
  const [approving, setApproving] = useState(false);
  const a = claim.approval;

  if (claim.state === 'reported') return null;

  if (claim.state === 'denied' && !a) {
    return (
      <Card withBorder padding="md">
        <Title order={3} fz="lg" mb="xs">Decision</Title>
        <Denial />
      </Card>
    );
  }
  if (!a) return null;

  const needed = a.approvalsRequired ?? 1;
  const assessing = claim.state === 'in_assessment';

  async function approve() {
    setApproving(true);
    await mutate('/approve', { version: claim.version }, { done: 'Your approval is recorded.' });
    setApproving(false);
  }

  return (
    <Card withBorder padding="md">
      <Group justify="space-between" mb="sm" wrap="wrap">
        <Title order={3} fz="lg">Approval</Title>
        <PriorityBadge priority={a.priority} />
      </Group>
      <Stack gap="sm">
        <Text size="sm">
          {a.ruleId === null && a.ruleName === 'Default rule' ? 'No rule matched, so the default applies' : <>Decided by rule <b>{a.ruleName}</b></>}: needs{' '}
          <b>{needed} approval{needed === 1 ? '' : 's'}</b> from {GROUP_TEXT[a.group]}
          {a.group === 'users' && a.approvers.length > 0 ? ` (${a.approvers.map((u) => u.name).join(', ')})` : ''}.
        </Text>

        <SettlementAmount />

        <Stack gap={4}>
          <Text size="sm" fw={600} className="num">
            {a.approvalsGiven} of {needed} approval{needed === 1 ? '' : 's'} given
          </Text>
          {a.approvals.length > 0 && (
            <List size="sm" spacing={2}>
              {a.approvals.map((ap) => (
                <List.Item key={ap.user.id}>
                  {ap.user.name} approved <Money value={ap.amount} />, <When at={ap.createdAt} />
                </List.Item>
              ))}
            </List>
          )}
          {claim.decisions.some((d) => d.kind === 'approve' && !d.counts) && (
            <Text size="xs" c="dimmed">
              Earlier approvals no longer count because the settlement amount changed or the claim went back for information:{' '}
              {claim.decisions
                .filter((d) => d.kind === 'approve' && !d.counts)
                .map((d) => `${d.user.name} (${formatMoney(d.amount, currency)})`)
                .join(', ')}
              .
            </Text>
          )}
        </Stack>

        {claim.state === 'denied' && <Denial />}
        {claim.approvedAt && (
          <Alert color="reed" variant="light">
            <Text size="sm">
              Approved <When at={claim.approvedAt} />. Settlement <Money value={claim.settlementAmount} /> less the policy excess{' '}
              <Money value={claim.policy?.excess} /> leaves <b><Money value={claim.amountPayable} /></b> payable.
            </Text>
          </Alert>
        )}

        {assessing && (can('approve') || can('deny') || can('requestInfo') || can('reassign')) && (
          <Group gap="sm" mt="xs" wrap="wrap">
            {can('approve') && (
              <Button leftSection={<IconCheck size={16} />} onClick={approve} loading={approving} disabled={!claim.settlementAmount}>
                {claim.settlementAmount ? `Approve ${formatMoney(claim.settlementAmount, currency)}` : 'Approve'}
              </Button>
            )}
            {can('requestInfo') && (
              <Button variant="default" leftSection={<IconMessageQuestion size={16} />} onClick={() => setDialog('question')}>Ask for information</Button>
            )}
            {can('deny') && (
              <Button variant="default" color="brick" leftSection={<IconX size={16} />} onClick={() => setDialog('deny')}>Deny claim</Button>
            )}
            {can('reassign') && (
              <Button variant="subtle" leftSection={<IconUserShare size={16} />} onClick={() => setDialog('reassign')}>Reassign approval</Button>
            )}
          </Group>
        )}
        {assessing && can('approve') && !claim.settlementAmount && (
          <Text size="xs" c="dimmed">Set the settlement amount before approving.</Text>
        )}
        {assessing && !can('approve') && claim.allowedActions.length <= 1 && claim.acknowledgedBy && (
          <Text size="xs" c="dimmed">Waiting for {GROUP_TEXT[a.group]} to approve.</Text>
        )}
      </Stack>
      <TextDialog
        opened={dialog === 'deny'}
        onClose={() => setDialog(null)}
        title="Deny this claim"
        label="Reason for the denial"
        hint="The Handler who acknowledged the claim is emailed. A denied claim is closed for good."
        max={2000}
        submit="Deny claim"
        color="brick"
        run={(version, reason) => mutate('/deny', { version, reason }, { done: 'Claim denied.' })}
      />
      <TextDialog
        opened={dialog === 'question'}
        onClose={() => setDialog(null)}
        title="Ask for more information"
        label="Your question"
        hint="The claim waits in Information requested until the Handler answers. Approvals given so far stop counting."
        max={5000}
        submit="Send question"
        run={(version, question) => mutate('/request-information', { version, question }, { done: 'Question sent to the Handler.' })}
      />
      <ReassignDialog opened={dialog === 'reassign'} onClose={() => setDialog(null)} />
    </Card>
  );
}

function Denial() {
  const { claim } = useClaim();
  return (
    <Alert color="brick" variant="light" title={claim.deniedBy?.id === null ? `Denied automatically (${claim.deniedBy.name.replace(/^Rule: /, 'rule ')})` : `Denied by ${claim.deniedBy?.name ?? 'an approver'}`}>
      <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{claim.denialReason}</Text>
      {claim.deniedAt && <Text size="xs" c="dimmed" mt={4}><When at={claim.deniedAt} /></Text>}
    </Alert>
  );
}

function SettlementAmount() {
  const { claim, can, mutate } = useClaim();
  const [open, setOpen] = useState(false);
  const version = useFormVersion(open);
  const [amount, setAmount] = useState<string | number>('');
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    const ok = await mutate('/settlement-amount', { version, amount: String(amount) }, { done: 'Settlement amount saved.' });
    setSaving(false);
    if (ok) setOpen(false);
  }

  return (
    <Group gap="sm" align="flex-end" wrap="wrap">
      {open ? (
        <>
          <NumberInput
            label="Settlement amount"
            description={claim.approval?.approvalsGiven ? 'Changing it means approvals already given stop counting.' : undefined}
            value={amount}
            onChange={setAmount}
            decimalScale={2}
            min={0.01}
            thousandSeparator=","
            hideControls
            autoFocus
            w={220}
          />
          <Button onClick={save} loading={saving} disabled={amount === '' || Number(amount) <= 0}>Save amount</Button>
          <Button variant="default" onClick={() => setOpen(false)}>Cancel</Button>
        </>
      ) : (
        <>
          <Stack gap={0}>
            <Text size="xs" c="dimmed">Settlement amount</Text>
            <Text size="lg" fw={650}>{claim.settlementAmount ? <Money value={claim.settlementAmount} /> : <Text span c="dimmed">Not set yet</Text>}</Text>
          </Stack>
          {can('setAmount') && (
            <Button
              size="xs"
              variant="light"
              onClick={() => {
                setAmount(claim.settlementAmount ?? claim.values.amountClaimed ?? '');
                setOpen(true);
              }}
            >
              {claim.settlementAmount ? 'Change amount' : 'Set amount'}
            </Button>
          )}
        </>
      )}
    </Group>
  );
}

export function TextDialog({
  opened, onClose, title, label, hint, max, submit, color, run,
}: {
  opened: boolean;
  onClose: () => void;
  title: string;
  label: string;
  hint?: string;
  max: number;
  submit: string;
  color?: string;
  run: (version: number, text: string) => Promise<boolean>;
}) {
  const version = useFormVersion(opened);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    const ok = await run(version, text.trim());
    setBusy(false);
    if (ok) {
      setText('');
      onClose();
    }
  }
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="lg">
      <Stack>
        {hint && <Text size="sm" c="dimmed">{hint}</Text>}
        <Textarea label={label} autosize minRows={4} maxRows={12} value={text} onChange={(e) => setText(e.currentTarget.value)} maxLength={max} data-autofocus />
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button color={color} onClick={go} loading={busy} disabled={!text.trim()}>{submit}</Button>
        </Group>
      </Stack>
    </Modal>
  );
}

function ReassignDialog({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const { claim, mutate } = useClaim();
  const version = useFormVersion(opened);
  const needed = claim.approval?.approvalsRequired ?? 1;
  const directory = useQuery({ queryKey: ['directory'], queryFn: () => api<ItemsResponse<DirectoryUser>>('/users/directory'), enabled: opened, staleTime: 60_000 });
  const adjusters = (directory.data?.items ?? []).filter((u) => u.role === 'adjuster' && u.active && u.id !== claim.acknowledgedBy?.id);
  const [ids, setIds] = useState<string[]>(() => (claim.approval?.group === 'users' ? claim.approval.approvers.map((u) => String(u.id)) : []));
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    const ok = await mutate('/reassign', { version, userIds: ids.map(Number) }, { done: 'Approval reassigned. The new approvers have been emailed.' });
    setBusy(false);
    if (ok) onClose();
  }
  return (
    <Modal opened={opened} onClose={onClose} title="Reassign approval" size="lg">
      <Stack>
        <Text size="sm" c="dimmed">
          Choose the Adjusters who should approve this claim instead, for example while someone is away. It needs {needed} approval{needed === 1 ? '' : 's'}, so pick at least {needed}.
          Approvals already given by people you keep still count.
        </Text>
        <MultiSelect
          label="Approvers"
          data={adjusters.map((u) => ({ value: String(u.id), label: u.name }))}
          value={ids}
          onChange={setIds}
          searchable
          maxValues={20}
          nothingFoundMessage="No other active Adjusters"
        />
        {ids.length > 0 && ids.length < needed && <Badge color="amber" variant="light">Pick {needed - ids.length} more</Badge>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={go} loading={busy} disabled={ids.length < needed}>Reassign</Button>
        </Group>
      </Stack>
    </Modal>
  );
}
