import { Button, Card, NumberInput, Select, Stack, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import type { Organisation } from '../../api/types';
import { PageHeader } from '../../components/common';
import { notifyDone, notifyError } from '../../lib/errors';
import { TIMEZONES } from '../../lib/format';
import { meQueryKey, useSession } from '../../lib/session';

const CURRENCIES = ['GBP', 'EUR', 'USD', 'CAD', 'AUD', 'NZD', 'CHF', 'SEK', 'NOK', 'DKK', 'PLN', 'ZAR', 'INR', 'JPY', 'SGD'];

export function OrgSettingsPage() {
  const { org } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState(org.name);
  const [timezone, setTimezone] = useState<string | null>(org.timezone);
  const [currency, setCurrency] = useState<string | null>(org.currency);
  const [days, setDays] = useState<string | number>(org.ackBusinessDays);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      await api<Organisation>('/org', { method: 'PATCH', body: { name: name.trim(), timezone, currency, ackBusinessDays: Number(days) } });
      await qc.invalidateQueries({ queryKey: meQueryKey });
      notifyDone('Organisation settings saved.');
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader title="Organisation settings" description="These apply to everyone in your organisation." />
      <Card withBorder maw={560}>
        <Stack>
          <TextInput label="Organisation name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={200} />
          <Select
            label="Timezone"
            description="Decides which day a claim was received on, and so its acknowledgement deadline."
            data={TIMEZONES}
            value={timezone}
            onChange={setTimezone}
            searchable
            allowDeselect={false}
          />
          <Select
            label="Currency"
            description="All amounts on claim forms, settlements and payments are in this currency."
            data={[...new Set([org.currency, ...CURRENCIES])]}
            value={currency}
            onChange={setCurrency}
            searchable
            allowDeselect={false}
          />
          <NumberInput
            label="Acknowledgement period"
            description="Business days (Monday to Friday) to acknowledge a claim. The deadline is 23:59 on the last day. Applies to claims received from now on."
            value={days}
            onChange={setDays}
            min={1}
            max={30}
            allowDecimal={false}
            suffix=" business days"
            w={260}
          />
          <Button onClick={save} loading={busy} w="fit-content" disabled={!name.trim()}>Save settings</Button>
        </Stack>
      </Card>
    </>
  );
}
