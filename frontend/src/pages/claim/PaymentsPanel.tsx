import { Alert, Button, Card, Group, NumberInput, SimpleGrid, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { DateInput } from '@mantine/dates';
import { IconCash, IconCircleCheck } from '@tabler/icons-react';
import { useState } from 'react';
import { ApiError } from '../../api/client';
import { Money, When } from '../../components/common';
import { formatDate, formatMoney, todayIn } from '../../lib/format';
import { useSession } from '../../lib/session';
import { useClaim, useFormVersion } from './context';

export function PaymentsPanel() {
  const { claim, can, mutate } = useClaim();
  const { org } = useSession();
  const [recording, setRecording] = useState(false);
  const [settling, setSettling] = useState(false);
  if (claim.amountPayable === null) return null;

  return (
    <Card withBorder padding="md">
      <Group justify="space-between" mb="sm" wrap="wrap">
        <Title order={3} fz="lg">Payments</Title>
        {can('recordPayment') && !recording && (
          <Button size="xs" leftSection={<IconCash size={14} />} onClick={() => setRecording(true)}>Record a payment</Button>
        )}
      </Group>
      <SimpleGrid cols={{ base: 1, xs: 3 }} spacing="xs" mb="sm">
        <Stack gap={0}><Text size="xs" c="dimmed">Payable</Text><Text fw={650}><Money value={claim.amountPayable} /></Text></Stack>
        <Stack gap={0}><Text size="xs" c="dimmed">Paid</Text><Text fw={650}><Money value={claim.amountPaid} /></Text></Stack>
        <Stack gap={0}><Text size="xs" c="dimmed">Still to pay</Text><Text fw={650}><Money value={claim.amountOutstanding} /></Text></Stack>
      </SimpleGrid>
      {recording && <RecordPayment onDone={() => setRecording(false)} today={todayIn(org.timezone)} />}
      {claim.payments.length > 0 ? (
        <Table.ScrollContainer minWidth={520}>
          <Table className="stack-table">
            <Table.Thead>
              <Table.Tr><Table.Th>Date</Table.Th><Table.Th>Reference</Table.Th><Table.Th ta="right">Amount</Table.Th><Table.Th>Recorded by</Table.Th></Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {claim.payments.map((p) => (
                <Table.Tr key={p.id}>
                  <Table.Td data-label="Date" className="num">{formatDate(p.date)}</Table.Td>
                  <Table.Td data-label="Reference">{p.reference}</Table.Td>
                  <Table.Td data-label="Amount" ta="right"><Money value={p.amount} /></Table.Td>
                  <Table.Td data-label="Recorded by"><Text size="sm">{p.recordedBy}</Text><Text size="xs" c="dimmed"><When at={p.createdAt} /></Text></Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
      ) : (
        <Text size="sm" c="dimmed">No payments yet.</Text>
      )}
      {can('markSettled') && (
        <Alert color="heron" mt="sm" title="Nothing is payable on this claim">
          <Group justify="space-between" wrap="wrap">
            <Text size="sm">The settlement amount doesn’t exceed the policy excess, so you can close the claim without a payment.</Text>
            <Button
              size="xs"
              leftSection={<IconCircleCheck size={14} />}
              loading={settling}
              onClick={async () => {
                setSettling(true);
                await mutate('/settle', { version: claim.version }, { done: 'Claim marked settled.' });
                setSettling(false);
              }}
            >
              Mark settled
            </Button>
          </Group>
        </Alert>
      )}
    </Card>
  );
}

function RecordPayment({ onDone, today }: { onDone: () => void; today: string }) {
  const { claim, mutate } = useClaim();
  const { currency } = useSession();
  const version = useFormVersion(true);
  const [amount, setAmount] = useState<string | number>(claim.amountOutstanding ?? '');
  const [date, setDate] = useState<string | null>(today);
  const [reference, setReference] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const outstanding = Number(claim.amountOutstanding ?? 0);

  async function save() {
    setBusy(true);
    setError(null);
    const ok = await mutate('/payments', { version, amount: String(amount), date, reference: reference.trim() }, {
      done: 'Payment recorded.',
      onError: (e) => {
        if (e instanceof ApiError && (e.code === 'exceeds_payable' || e.code === 'duplicate_payment_reference')) {
          setError(e.message);
          return true;
        }
        return false;
      },
    });
    setBusy(false);
    if (ok) onDone();
  }

  const tooMuch = Number(amount) > outstanding + 1e-9;
  return (
    <Card withBorder padding="sm" mb="sm" bg="gray.0">
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="sm">
          <NumberInput
            label="Amount"
            value={amount}
            onChange={setAmount}
            decimalScale={2}
            min={0.01}
            max={outstanding}
            thousandSeparator=","
            hideControls
            error={tooMuch ? `At most ${formatMoney(outstanding, currency)} is still to pay` : undefined}
          />
          <DateInput label="Payment date" valueFormat="D MMM YYYY" value={date} onChange={setDate} />
          <TextInput label="Payment reference" value={reference} onChange={(e) => setReference(e.currentTarget.value)} maxLength={100} placeholder="e.g. BACS-20481" />
        </SimpleGrid>
        {error && <Alert color="brick">{error}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onDone}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!reference.trim() || !date || amount === '' || Number(amount) <= 0 || tooMuch}>Record payment</Button>
        </Group>
      </Stack>
    </Card>
  );
}
