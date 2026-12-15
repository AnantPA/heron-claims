import { Button, Card, Select, Stack, Text, TextInput } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../api/client';
import type { MeResponse } from '../api/types';
import { PageHeader } from '../components/common';
import { notifyDone, notifyError } from '../lib/errors';
import { formatDateTimeWithZone, TIMEZONES } from '../lib/format';
import { meQueryKey, ROLE_LABEL, useSession } from '../lib/session';

export function ProfilePage() {
  const { user, org } = useSession();
  const qc = useQueryClient();
  const [name, setName] = useState(user.name);
  const [timezone, setTimezone] = useState<string | null>(user.timezone);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    try {
      const me = await api<MeResponse>('/me', { method: 'PATCH', body: { name: name.trim(), timezone } });
      qc.setQueryData(meQueryKey, me);
      notifyDone('Profile saved. Times are now shown in your timezone.');
    } catch (e) {
      notifyError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader title="Your profile" description={`${ROLE_LABEL[user.role]} at ${org.name}, signed in as ${user.email}.`} />
      <Card withBorder maw={520}>
        <Stack>
          <TextInput label="Name" value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={200} />
          <Select
            label="Your timezone"
            description="Every date and time in Heron is shown in this timezone."
            data={TIMEZONES}
            value={timezone}
            onChange={setTimezone}
            searchable
            allowDeselect={false}
          />
          {timezone && <Text size="xs" c="dimmed">Right now that’s {formatDateTimeWithZone(new Date().toISOString(), timezone)}.</Text>}
          <Button onClick={save} loading={busy} disabled={!name.trim() || !timezone} w="fit-content">Save profile</Button>
        </Stack>
      </Card>
    </>
  );
}
