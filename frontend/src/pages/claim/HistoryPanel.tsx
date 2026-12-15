import { Loader, Stack, Text, Timeline } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { api } from '../../api/client';
import type { ClaimHistoryResponse } from '../../api/types';
import { ErrorState, When } from '../../components/common';
import { describeAudit } from '../../lib/auditText';
import { useSession } from '../../lib/session';

/** Everything that happened to the claim, who did it and when (newest first). */
export function HistoryPanel({ claimId }: { claimId: number }) {
  const { currency } = useSession();
  const q = useQuery({ queryKey: ['claim-history', claimId], queryFn: () => api<ClaimHistoryResponse>(`/claims/${claimId}/history`) });
  if (q.isPending) return <Loader size="sm" />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = [...q.data.items].reverse();
  return (
    <Timeline bulletSize={10} lineWidth={2} color="heron" active={items.length}>
      {items.map((e) => {
        const { text, detail } = describeAudit(e, currency);
        return (
          <Timeline.Item key={e.id} title={<Text size="sm" fw={600}>{text}</Text>}>
            <Stack gap={0}>
              {detail?.filter(Boolean).map((line, i) => (
                <Text key={i} size="xs" style={{ whiteSpace: 'pre-wrap' }}>{line}</Text>
              ))}
              <Text size="xs" c="dimmed">
                {e.actor.label}, <When at={e.createdAt} />
              </Text>
            </Stack>
          </Timeline.Item>
        );
      })}
    </Timeline>
  );
}
