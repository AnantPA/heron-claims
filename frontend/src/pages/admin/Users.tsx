import { Badge, Button, Card, Group, Modal, PasswordInput, Select, SimpleGrid, Stack, Switch, Table, Text, TextInput } from '@mantine/core';
import { IconPlus } from '@tabler/icons-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { api } from '../../api/client';
import { ROLES, type ItemsResponse, type Role, type User } from '../../api/types';
import { ErrorState, PageHeader, When } from '../../components/common';
import { errorMessage, notifyDone } from '../../lib/errors';
import { TIMEZONES } from '../../lib/format';
import { ROLE_LABEL, useSession } from '../../lib/session';

const ROLE_HELP: Record<Role, string> = {
  handler: 'Uploads and checks claim forms, manages policies, acknowledges claims and answers questions.',
  adjuster: 'Assesses claims waiting for their sign-off: sets the amount, approves, denies or asks questions.',
  admin: 'Everything a Handler can do, plus settings, users, rules, API keys, webhooks and payments.',
};

export function UsersPage() {
  const { user: me } = useSession();
  const q = useQuery({ queryKey: ['users'], queryFn: () => api<ItemsResponse<User>>('/users') });
  const [editing, setEditing] = useState<User | 'new' | null>(null);
  return (
    <>
      <PageHeader title="Users" actions={<Button leftSection={<IconPlus size={16} />} onClick={() => setEditing('new')}>Add user</Button>} />
      {q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
        <Card withBorder padding={0}>
          <Table.ScrollContainer minWidth={720}>
            <Table className="stack-table">
              <Table.Thead><Table.Tr><Table.Th>Name</Table.Th><Table.Th>Email</Table.Th><Table.Th>Role</Table.Th><Table.Th>Timezone</Table.Th><Table.Th>Added</Table.Th><Table.Th /></Table.Tr></Table.Thead>
              <Table.Tbody>
                {q.data?.items.map((u) => (
                  <Table.Tr key={u.id} style={{ opacity: u.active ? 1 : 0.55 }}>
                    <Table.Td data-primary>{u.name}{u.id === me.id ? ' (you)' : ''}{!u.active && <Badge ml="xs" size="xs" color="gray">Deactivated</Badge>}</Table.Td>
                    <Table.Td data-label="Email" style={{ overflowWrap: 'anywhere' }}>{u.email}</Table.Td>
                    <Table.Td data-label="Role">{ROLE_LABEL[u.role]}</Table.Td>
                    <Table.Td data-label="Timezone">{u.timezone}</Table.Td>
                    <Table.Td data-label="Added"><Text size="sm"><When at={u.createdAt} /></Text></Table.Td>
                    <Table.Td ta="right"><Button size="xs" variant="subtle" onClick={() => setEditing(u)}>Edit</Button></Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Card>
      )}
      {editing && <UserDialog user={editing === 'new' ? null : editing} self={editing !== 'new' && editing.id === me.id} onClose={() => setEditing(null)} />}
    </>
  );
}

function UserDialog({ user, self, onClose }: { user: User | null; self: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { org } = useSession();
  const [name, setName] = useState(user?.name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [role, setRole] = useState<Role | null>(user?.role ?? null);
  const [timezone, setTimezone] = useState<string | null>(user?.timezone ?? org.timezone);
  const [active, setActive] = useState(user?.active ?? true);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    setError(null);
    try {
      if (user) {
        const body: Record<string, unknown> = { name: name.trim(), timezone };
        if (!self) Object.assign(body, { role, active });
        if (password) body.password = password;
        await api(`/users/${user.id}`, { method: 'PATCH', body });
      } else {
        await api('/users', { method: 'POST', body: { name: name.trim(), email: email.trim(), role, timezone, password } });
      }
      await qc.invalidateQueries({ queryKey: ['users'] });
      await qc.invalidateQueries({ queryKey: ['directory'] });
      notifyDone(user ? 'User saved.' : 'User added. Share their password with them securely.');
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal opened onClose={onClose} title={user ? `Edit ${user.name}` : 'Add a user'} size="lg">
      <Stack>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextInput label="Name" required value={name} onChange={(e) => setName(e.currentTarget.value)} maxLength={200} />
          <TextInput label="Email" required type="email" value={email} onChange={(e) => setEmail(e.currentTarget.value)} disabled={!!user} maxLength={254} />
          <Select label="Role" required data={ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))} value={role} onChange={(v) => setRole(v as Role | null)} disabled={self} allowDeselect={false} description={role ? ROLE_HELP[role] : undefined} />
          <Select label="Timezone" data={TIMEZONES} value={timezone} onChange={setTimezone} searchable allowDeselect={false} />
          <PasswordInput label={user ? 'New password' : 'Password'} description={user ? 'Leave empty to keep the current one. Changing it signs them out.' : 'At least 8 characters'} required={!user} value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
        </SimpleGrid>
        {user && (
          <Switch label="Active" description={self ? 'You can’t deactivate yourself.' : 'Deactivated users can’t sign in, and are signed out now.'} checked={active} onChange={(e) => setActive(e.currentTarget.checked)} disabled={self} />
        )}
        {error && <Text c="brick.8" size="sm">{error}</Text>}
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={busy} disabled={!name.trim() || !role || !timezone || (!user && (!email.trim() || password.length < 8)) || (!!password && password.length < 8)}>
            {user ? 'Save user' : 'Add user'}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
