import { Alert, Button, Center, Group, Stack, Text } from '@mantine/core';
import { IconAlertTriangle, IconRefresh } from '@tabler/icons-react';
import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** When this changes (for example the page address), a shown error is cleared and the children are tried again. */
  resetKey?: unknown;
  /** Fill the window: for the boundary around the whole app, where there is no layout to sit in. */
  fullPage?: boolean;
}

interface State {
  error: Error | null;
  resetKey: unknown;
}

/**
 * Catches an error thrown while rendering, so one broken screen shows a message instead of
 * unmounting the whole app and leaving a blank page.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, resetKey: this.props.resetKey };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey !== state.resetKey ? { error: null, resetKey: props.resetKey } : null;
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Heron: a screen failed to render', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const body = (
      <Alert color="brick" icon={<IconAlertTriangle size={18} />} title="Something went wrong on this screen" maw={640}>
        <Stack gap="xs" align="flex-start">
          <Text size="sm">Heron hit an unexpected problem showing this. Nothing you saved has been lost.</Text>
          <Group gap="xs">
            <Button size="xs" variant="light" color="brick" onClick={() => this.setState({ error: null })}>Try again</Button>
            <Button size="xs" variant="subtle" color="brick" leftSection={<IconRefresh size={14} />} onClick={() => window.location.reload()}>
              Reload the page
            </Button>
          </Group>
        </Stack>
      </Alert>
    );
    return this.props.fullPage ? <Center mih="100vh" p="md">{body}</Center> : body;
  }
}
