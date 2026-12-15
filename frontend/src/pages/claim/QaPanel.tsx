import { Badge, Button, Card, Group, Stack, Text, Textarea, Title } from '@mantine/core';
import { useState } from 'react';
import { When } from '../../components/common';
import { useClaim, useFormVersion } from './context';

/** The information-request thread: the Adjuster's questions and the Handler's answers. */
export function QaPanel() {
  const { claim, can, mutate } = useClaim();
  const answering = can('respond');
  const [answer, setAnswer] = useState('');
  // The answer counts as an open edit once something is typed, so a change by someone else is flagged.
  const version = useFormVersion(answering && answer.trim().length > 0);
  const [busy, setBusy] = useState(false);
  if (!claim.messages.length && !answering) return null;

  async function send() {
    setBusy(true);
    const ok = await mutate('/respond', { version, answer: answer.trim() }, { done: 'Answer sent. The approval rules have been checked again.' });
    setBusy(false);
    if (ok) setAnswer('');
  }

  return (
    <Card withBorder padding="md">
      <Title order={3} fz="lg" mb="sm">Questions and answers</Title>
      <Stack gap="sm">
        {claim.messages.map((m) => (
          <Stack key={m.id} gap={2} pl="sm" style={{ borderLeft: `3px solid var(--mantine-color-${m.kind === 'question' ? 'amber' : 'heron'}-6)` }}>
            <Group gap="xs">
              <Badge size="xs" color={m.kind === 'question' ? 'amber' : 'heron'} variant="light">{m.kind === 'question' ? 'Question' : 'Answer'}</Badge>
              <Text size="sm" fw={600}>{m.user.name}</Text>
              <Text size="xs" c="dimmed"><When at={m.createdAt} /></Text>
            </Group>
            <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>{m.body}</Text>
          </Stack>
        ))}
        {answering && (
          <Stack gap="xs">
            <Textarea
              label="Your answer"
              description="Sending it returns the claim to assessment and checks the approval rules again."
              autosize
              minRows={3}
              value={answer}
              onChange={(e) => setAnswer(e.currentTarget.value)}
              maxLength={5000}
            />
            <Group justify="flex-end">
              <Button onClick={send} loading={busy} disabled={!answer.trim()}>Send answer</Button>
            </Group>
          </Stack>
        )}
      </Stack>
    </Card>
  );
}
