import { Alert, Button, Card, Center, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { LoginResponse } from '../api/types';
import { errorMessage } from '../lib/errors';
import { meQueryKey } from '../lib/session';

export function LoginPage() {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api<LoginResponse>('/auth/login', { method: 'POST', body: { email, password } });
      await qc.invalidateQueries({ queryKey: meQueryKey });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Center mih="100dvh" p="md" className="login-page">
      <Card withBorder padding="xl" w="100%" maw={400} shadow="sm">
        <form onSubmit={submit}>
          <Stack>
            <Stack gap={10} align="flex-start">
              <span className="brand-mark brand-mark-lg" aria-hidden="true">
                <svg width="24" height="24" viewBox="0 0 24 24">
                  <path d="M5 20c4-1 6-4 7-8 1-4 3-7 7-8-1 3-2 5-4 6 2 0 3 1 4 2-3 0-5 1-6 3-1 3-3 5-8 5z" fill="currentColor" />
                </svg>
              </span>
              <Stack gap={2}>
                <Title order={1} fz={26}>Heron Claims</Title>
                <Text c="dimmed" size="sm">Sign in with your work email.</Text>
              </Stack>
            </Stack>
            {error && <Alert color="brick">{error}</Alert>}
            <TextInput label="Email" type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.currentTarget.value)} autoFocus />
            <PasswordInput label="Password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.currentTarget.value)} />
            <Button type="submit" loading={busy} fullWidth mt={4}>Sign in</Button>
          </Stack>
        </form>
      </Card>
    </Center>
  );
}
