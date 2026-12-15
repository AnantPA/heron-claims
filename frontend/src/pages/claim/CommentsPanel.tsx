import { Avatar, Button, Card, Group, Popover, Stack, Text, Textarea, Title, UnstyledButton } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { api, ApiError } from '../../api/client';
import type { ClaimComment, ClaimDetail, ItemsResponse, MentionableUser } from '../../api/types';
import { When } from '../../components/common';
import { notifyError } from '../../lib/errors';
import { ROLE_LABEL } from '../../lib/session';
import { useClaim } from './context';

const TOKEN = /@\[([^\]]+)\]\((\d+)\)/g;

/** Shows a comment with each @mention highlighted. */
function CommentBody({ body }: { body: string }) {
  const parts: Array<string | { name: string }> = [];
  let last = 0;
  for (const m of body.matchAll(TOKEN)) {
    parts.push(body.slice(last, m.index));
    parts.push({ name: m[1]! });
    last = m.index! + m[0].length;
  }
  parts.push(body.slice(last));
  return (
    <Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
      {parts.map((p, i) => (typeof p === 'string' ? <Fragment key={i}>{p}</Fragment> : <span key={i} className="mention">@{p.name}</span>))}
    </Text>
  );
}

export function CommentsPanel() {
  const { claim, can } = useClaim();
  return (
    <Card withBorder padding="md">
      <Title order={3} fz="lg" mb="sm">Comments</Title>
      <Stack gap="sm">
        {claim.comments.length === 0 && <Text size="sm" c="dimmed">No comments yet. Type @ to mention a colleague; they’ll get an email.</Text>}
        {claim.comments.map((c) => (
          <Group key={c.id} align="flex-start" gap="sm" wrap="nowrap">
            <Avatar size={28} radius="xl" color="heron">{c.user.name.split(/\s+/).slice(0, 2).map((p) => p[0]).join('')}</Avatar>
            <Stack gap={0} style={{ flex: 1 }}>
              <Group gap="xs">
                <Text size="sm" fw={600}>{c.user.name}</Text>
                <Text size="xs" c="dimmed"><When at={c.createdAt} /></Text>
              </Group>
              <CommentBody body={c.body} />
            </Stack>
          </Group>
        ))}
        {can('comment') && <Composer />}
      </Stack>
    </Card>
  );
}

function Composer() {
  const { claim } = useClaim();
  const qc = useQueryClient();
  const ref = useRef<HTMLTextAreaElement>(null);
  const listId = useId();
  const [text, setText] = useState('');
  const [picked, setPicked] = useState<Map<string, number>>(new Map());
  const [query, setQuery] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const people = useQuery({
    queryKey: ['mentionable', claim.id],
    queryFn: () => api<ItemsResponse<MentionableUser>>(`/claims/${claim.id}/mentionable`),
    staleTime: 60_000,
  });

  const matches = useMemo(() => {
    if (query === null) return [];
    const q = query.toLowerCase();
    return (people.data?.items ?? []).filter((u) => u.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(q)) || u.name.toLowerCase().startsWith(q)).slice(0, 6);
  }, [query, people.data]);

  function onChange(value: string, caret: number) {
    setText(value);
    setError(null);
    const m = /(^|\s)@([\p{L}'-]*(?: [\p{L}'-]*)?)$/u.exec(value.slice(0, caret));
    setQuery(m ? m[2]! : null);
    setActive(0);
  }

  function choose(u: MentionableUser) {
    const el = ref.current;
    const caret = el?.selectionStart ?? text.length;
    const before = text.slice(0, caret).replace(/@([\p{L}'-]*(?: [\p{L}'-]*)?)$/u, `@${u.name} `);
    const next = before + text.slice(caret);
    setText(next);
    setPicked((p) => new Map(p).set(u.name, u.id));
    setQuery(null);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(before.length, before.length);
    });
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (query === null || matches.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % matches.length); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a - 1 + matches.length) % matches.length); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(matches[active]!); }
    else if (e.key === 'Escape') setQuery(null);
  }

  async function post() {
    // "@Hannah Price" chosen from the list becomes "@[Hannah Price](12)", so the server knows who to notify.
    let body = text.trim();
    for (const [name, id] of [...picked].sort((a, b) => b[0].length - a[0].length)) {
      body = body.split(`@${name}`).join(`@[${name}](${id})`);
    }
    setBusy(true);
    try {
      const comment = await api<ClaimComment>(`/claims/${claim.id}/comments`, { method: 'POST', body: { body } });
      qc.setQueryData<ClaimDetail>(['claim', claim.id], (c) => (c ? { ...c, comments: [...c.comments, comment] } : c));
      setText('');
      setPicked(new Map());
    } catch (e) {
      if (e instanceof ApiError && e.code === 'cannot_mention') setError(e.message);
      else notifyError(e, 'Couldn’t post the comment');
    } finally {
      setBusy(false);
    }
  }

  const listOpen = query !== null && matches.length > 0;
  return (
    <Stack gap="xs">
      {/* The list is a portalled popover: the comments card clips anything positioned inside it. */}
      <Popover opened={listOpen} position="bottom-start" offset={4} withinPortal withRoles={false} trapFocus={false} returnFocus={false} closeOnEscape={false} middlewares={{ flip: true, shift: true }}>
        <Popover.Target>
          <div>
            <Textarea
              ref={ref}
              aria-label="Write a comment"
              placeholder="Write a comment. Type @ to mention someone."
              autosize
              minRows={2}
              maxRows={8}
              value={text}
              maxLength={5000}
              onChange={(e) => onChange(e.currentTarget.value, e.currentTarget.selectionStart ?? e.currentTarget.value.length)}
              onKeyDown={onKeyDown}
              onBlur={() => setTimeout(() => setQuery(null), 150)}
              error={error ?? undefined}
              aria-autocomplete="list"
              aria-expanded={listOpen}
              aria-controls={listOpen ? listId : undefined}
              aria-activedescendant={listOpen ? `${listId}-${active}` : undefined}
            />
          </div>
        </Popover.Target>
        <Popover.Dropdown p={4} miw={260} maw="calc(100vw - 32px)" onMouseDown={(e) => e.preventDefault()}>
          <div role="listbox" id={listId} aria-label="People to mention">
            {matches.map((u, i) => (
              <UnstyledButton
                key={u.id}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                tabIndex={-1}
                onMouseDown={(e) => { e.preventDefault(); choose(u); }}
                onMouseEnter={() => setActive(i)}
                px="sm"
                py={8}
                w="100%"
                bg={i === active ? 'heron.0' : undefined}
                style={{ borderRadius: 4, display: 'block' }}
              >
                <Group gap="md" justify="space-between" wrap="nowrap">
                  <Text size="sm" fw={i === active ? 600 : undefined}>{u.name}</Text>
                  <Text size="xs" c="dimmed">{ROLE_LABEL[u.role]}</Text>
                </Group>
              </UnstyledButton>
            ))}
          </div>
        </Popover.Dropdown>
      </Popover>
      <Group justify="flex-end">
        <Button size="xs" onClick={post} loading={busy} disabled={!text.trim()}>Post comment</Button>
      </Group>
    </Stack>
  );
}
