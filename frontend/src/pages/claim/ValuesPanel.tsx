import { Alert, Badge, Button, Card, Group, Loader, NumberInput, Select, SimpleGrid, Stack, Text, Textarea, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { IconCheck, IconPencil, IconRefresh } from '@tabler/icons-react';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import { LOSS_TYPES, MISSING_VALUE_LABELS, type ClaimValueField, type ClaimValues, type LossType, type MissingValueField, type Policy } from '../../api/types';
import { Confidence, Money, ProcessingBadge } from '../../components/common';
import { formatDate } from '../../lib/format';
import { useSession } from '../../lib/session';
import { PolicyPicker } from '../ClaimsList';
import { useClaim, useFormVersion } from './context';

const FIELDS: Array<{ key: ClaimValueField; label: string }> = [
  { key: 'policyNumber', label: 'Policy number' },
  { key: 'policyholderName', label: 'Policyholder' },
  { key: 'incidentDate', label: 'Date of incident' },
  { key: 'amountClaimed', label: 'Amount claimed' },
  { key: 'lossType', label: 'Type of loss' },
  { key: 'description', label: 'Description' },
];

export function ValuesPanel() {
  const { claim, can, mutate } = useClaim();
  const { is } = useSession();
  const [editing, setEditing] = useState(false);
  // What the server said was missing, for the version it checked; any later change to the claim hides it.
  const [missingAt, setMissingAt] = useState<{ version: number; fields: MissingValueField[] } | null>(null);
  const missing = missingAt?.version === claim.version ? missingAt.fields : null;
  const [acking, setAcking] = useState(false);

  const reading = claim.processingStatus === 'pending' || claim.processingStatus === 'processing';

  async function acknowledge() {
    setAcking(true);
    setMissingAt(null);
    await mutate('/acknowledge', { version: claim.version }, {
      done: 'Claim acknowledged. The approval rules have been applied.',
      onError: (e) => {
        if (e instanceof ApiError && e.code === 'missing_values') {
          setMissingAt({ version: claim.version, fields: (e.details as { missing?: MissingValueField[] } | undefined)?.missing ?? [] });
          return true;
        }
        return false;
      },
    });
    setAcking(false);
  }

  return (
    <Card withBorder padding="md">
      <Group justify="space-between" mb="sm" wrap="wrap">
        <Group gap="sm">
          <Title order={3} fz="lg">What the form says</Title>
          <ProcessingBadge status={claim.processingStatus} />
        </Group>
        <Group gap="xs">
          {can('retryProcessing') && (
            <Button size="xs" variant="light" leftSection={<IconRefresh size={14} />} onClick={() => void mutate('/retry-processing', {}, { done: 'The form will be read again.' })}>
              Read the form again
            </Button>
          )}
          {can('edit') && !editing && (
            <Button size="xs" variant="default" leftSection={<IconPencil size={14} />} onClick={() => setEditing(true)}>
              Correct values or policy
            </Button>
          )}
        </Group>
      </Group>

      {reading && (
        <Alert color="heron" icon={<Loader size={16} />} mb="sm">Reading the form. The values appear here as soon as it’s done.</Alert>
      )}
      {claim.processingStatus === 'failed' && (
        <Alert color="brick" mb="sm" title="Heron couldn’t read this form">
          {claim.processingError ?? 'The form could not be read.'} {is('handler', 'admin') ? 'Enter the values by hand from the form.' : ''}
        </Alert>
      )}

      {editing ? (
        <EditValues onDone={() => setEditing(false)} />
      ) : (
        <>
          <dl className="values-list">
            {FIELDS.map((f) => (
              <div key={f.key} className="values-row">
                <dt><Text size="sm" c="dimmed">{f.label}</Text></dt>
                <dd>
                  <Text size="sm" style={{ whiteSpace: f.key === 'description' ? 'pre-wrap' : undefined }}>
                    <ValueText field={f.key} values={claim.values} />
                  </Text>
                  {claim.edited.includes(f.key) ? (
                    <Badge size="xs" color="gray" variant="outline">Corrected by hand</Badge>
                  ) : (
                    <Confidence value={claim.extraction?.[f.key]?.confidence} />
                  )}
                </dd>
              </div>
            ))}
          </dl>
          <PolicySummary />
        </>
      )}

      {can('acknowledge') && !editing && (
        <Stack gap="xs" mt="md">
          {missing && missing.length > 0 && (
            <Alert color="amber" title="Fill these in before acknowledging">
              Add {missing.map((m) => MISSING_VALUE_LABELS[m]).join(', ')}.
            </Alert>
          )}
          <Group justify="space-between" wrap="wrap">
            <Text size="sm" c="dimmed">Acknowledging applies the approval rules and starts the assessment.</Text>
            <Button leftSection={<IconCheck size={16} />} onClick={acknowledge} loading={acking} disabled={reading}>
              Acknowledge claim
            </Button>
          </Group>
        </Stack>
      )}
    </Card>
  );
}

function ValueText({ field, values }: { field: ClaimValueField; values: ClaimValues }) {
  const v = values[field];
  if (v === null || v === '') return <Text span c="dimmed" size="sm">Not found</Text>;
  if (field === 'amountClaimed') return <Money value={v} />;
  if (field === 'incidentDate') return <>{formatDate(v)}</>;
  return <>{v}</>;
}

function PolicySummary() {
  const { claim, can, mutate } = useClaim();
  const { is } = useSession();
  const p = claim.policy;
  if (!p) {
    return (
      <Alert color={claim.suggestedPolicy ? 'heron' : 'gray'} mt="sm" title="No policy linked yet">
        {claim.suggestedPolicy ? (
          <Group justify="space-between" wrap="wrap" gap="xs">
            <Text size="sm">
              The form’s policy number matches {claim.suggestedPolicy.policyNumber}, {claim.suggestedPolicy.policyholderName}.
            </Text>
            {can('edit') && (
              <Button size="xs" onClick={() => void mutate('', { version: claim.version, policyId: claim.suggestedPolicy!.id }, { method: 'PATCH', done: `Linked policy ${claim.suggestedPolicy!.policyNumber}.` })}>
                Link this policy
              </Button>
            )}
          </Group>
        ) : (
          <Text size="sm">No policy matches the form. {can('edit') ? 'Find it with “Correct values or policy”.' : ''}</Text>
        )}
      </Alert>
    );
  }
  return (
    <Card withBorder mt="sm" padding="sm" bg="var(--heron-head)" radius="sm">
      <Text size="xs" c="dimmed" fw={600} mb={6}>Linked policy</Text>
      <SimpleGrid cols={{ base: 2, sm: 4 }} spacing="xs" verticalSpacing="xs">
        <Stack gap={0}><Text size="xs" c="dimmed">Number</Text><Text size="sm" fw={600}>{p.policyNumber}</Text></Stack>
        <Stack gap={0}><Text size="xs" c="dimmed">Policyholder</Text><Text size="sm">{p.policyholderName}</Text></Stack>
        <Stack gap={0}><Text size="xs" c="dimmed">Cover</Text><Text size="sm">{p.coverType}</Text></Stack>
        <Stack gap={0}><Text size="xs" c="dimmed">Excess</Text><Text size="sm"><Money value={p.excess} /></Text></Stack>
        {is('adjuster', 'admin') && (
          <Stack gap={0}>
            <Text size="xs" c="dimmed">Date of birth</Text>
            <Text size="sm">{p.dateOfBirth ? formatDate(p.dateOfBirth) : 'Not recorded'}</Text>
          </Stack>
        )}
      </SimpleGrid>
    </Card>
  );
}

/** Correct the values read from the form and link the policy. Sends only what changed. */
function EditValues({ onDone }: { onDone: () => void }) {
  const { claim, mutate } = useClaim();
  const version = useFormVersion(true);
  const [v, setV] = useState<ClaimValues>({ ...claim.values });
  const [policy, setPolicy] = useState<Pick<Policy, 'id' | 'policyNumber' | 'policyholderName'> | null>(claim.policy ?? null);
  const [saving, setSaving] = useState(false);

  async function save() {
    const changed: Partial<Record<ClaimValueField, string | null>> = {};
    for (const f of FIELDS) {
      const now = (v[f.key] ?? '').toString().trim() || null;
      const before = claim.values[f.key];
      if (f.key === 'amountClaimed' ? (now === null ? before !== null : Number(now) !== Number(before)) : now !== before) changed[f.key] = now;
    }
    const body: Record<string, unknown> = { version };
    if (Object.keys(changed).length) body.values = changed;
    if ((policy?.id ?? null) !== (claim.policy?.id ?? null)) body.policyId = policy?.id ?? null;
    if (Object.keys(body).length === 1) return onDone();
    setSaving(true);
    const ok = await mutate('', body, { method: 'PATCH', done: 'Changes saved.' });
    setSaving(false);
    if (ok) onDone();
  }

  const set = (k: ClaimValueField) => (val: string | null) => setV((s) => ({ ...s, [k]: val }));
  return (
    <Stack gap="sm">
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <TextInput label="Policy number (as written on the form)" value={v.policyNumber ?? ''} onChange={(e) => set('policyNumber')(e.currentTarget.value)} maxLength={50} />
        <TextInput label="Policyholder" value={v.policyholderName ?? ''} onChange={(e) => set('policyholderName')(e.currentTarget.value)} maxLength={200} />
        <DateInput label="Date of incident" valueFormat="D MMM YYYY" value={v.incidentDate} onChange={(d) => set('incidentDate')(d)} clearable maxDate={new Date()} />
        <NumberInput
          label="Amount claimed"
          value={v.amountClaimed ?? ''}
          onChange={(n) => set('amountClaimed')(n === '' ? null : String(n))}
          decimalScale={2}
          min={0}
          thousandSeparator=","
          hideControls
        />
        <Select label="Type of loss" data={[...LOSS_TYPES]} value={v.lossType} onChange={(x) => set('lossType')(x as LossType | null)} clearable />
        <PolicyPicker
          label="Linked policy"
          value={policy?.id ?? null}
          valueLabel={policy ? `${policy.policyNumber} ${policy.policyholderName}` : undefined}
          onChange={(p) => setPolicy(p)}
        />
      </SimpleGrid>
      <Textarea label="Description" autosize minRows={3} maxRows={10} value={v.description ?? ''} onChange={(e) => set('description')(e.currentTarget.value)} maxLength={5000} />
      <Group justify="flex-end">
        <Button variant="default" onClick={onDone}>Cancel</Button>
        <Button onClick={save} loading={saving}>Save changes</Button>
      </Group>
    </Stack>
  );
}
