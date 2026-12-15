import { AppShell, Avatar, Burger, Group, Menu, NavLink, ScrollArea, Stack, Text, UnstyledButton } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconAdjustmentsHorizontal, IconAlertOctagon, IconChartBar, IconFileExport, IconFiles, IconHistory, IconKey, IconLogout,
  IconSettings, IconShieldCheck, IconUserCircle, IconUsers, IconWebhook,
} from '@tabler/icons-react';
import { type ReactNode } from 'react';
import { NavLink as RouterLink, Outlet, useLocation } from 'react-router-dom';
import type { Role } from '../api/types';
import { ROLE_LABEL, useSession } from '../lib/session';
import { ErrorBoundary } from './ErrorBoundary';

interface Item {
  to: string;
  label: string;
  icon: ReactNode;
  roles: Role[];
}

const WORK: Item[] = [
  { to: '/claims', label: 'Claims', icon: <IconFiles size={18} />, roles: ['handler', 'adjuster', 'admin'] },
  { to: '/policies', label: 'Policies', icon: <IconShieldCheck size={18} />, roles: ['handler', 'admin'] },
  { to: '/exports', label: 'Exports', icon: <IconFileExport size={18} />, roles: ['handler', 'adjuster', 'admin'] },
];
const ADMIN: Item[] = [
  { to: '/reports', label: 'Reports', icon: <IconChartBar size={18} />, roles: ['admin'] },
  { to: '/rules', label: 'Approval rules', icon: <IconAdjustmentsHorizontal size={18} />, roles: ['admin'] },
  { to: '/processing-failures', label: 'Unread forms', icon: <IconAlertOctagon size={18} />, roles: ['admin'] },
  { to: '/audit', label: 'Audit history', icon: <IconHistory size={18} />, roles: ['admin'] },
  { to: '/users', label: 'Users', icon: <IconUsers size={18} />, roles: ['admin'] },
  { to: '/api-keys', label: 'API keys', icon: <IconKey size={18} />, roles: ['admin'] },
  { to: '/webhooks', label: 'Webhooks', icon: <IconWebhook size={18} />, roles: ['admin'] },
  { to: '/settings', label: 'Organisation settings', icon: <IconSettings size={18} />, roles: ['admin'] },
];

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]!.toUpperCase()).join('');
}

export function Layout() {
  const { user, org, tz, signOut } = useSession();
  const [opened, { toggle, close }] = useDisclosure();
  const location = useLocation();
  const visible = (items: Item[]) => items.filter((i) => i.roles.includes(user.role));
  const link = (i: Item) => (
    <NavLink
      key={i.to}
      component={RouterLink}
      to={i.to}
      label={i.label}
      leftSection={i.icon}
      active={location.pathname === i.to || location.pathname.startsWith(`${i.to}/`)}
      onClick={close}
      variant="light"
    />
  );
  const admin = visible(ADMIN);
  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 232, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding={{ base: 'sm', xs: 'md', lg: 'lg' }}
    >
      <AppShell.Header style={{ borderBottom: '1px solid var(--heron-line)' }}>
        <Group h="100%" px={{ base: 'sm', sm: 'md' }} justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap" style={{ minWidth: 0 }}>
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" aria-label={opened ? 'Close navigation' : 'Open navigation'} aria-expanded={opened} />
            <UnstyledButton component={RouterLink} to="/claims" className="brand" onClick={close}>
              <span className="brand-mark" aria-hidden="true">
                <svg width="18" height="18" viewBox="0 0 24 24">
                  <path d="M5 20c4-1 6-4 7-8 1-4 3-7 7-8-1 3-2 5-4 6 2 0 3 1 4 2-3 0-5 1-6 3-1 3-3 5-8 5z" fill="currentColor" />
                </svg>
              </span>
              <Text component="span" fw={700} size="lg">Heron Claims</Text>
            </UnstyledButton>
            <Text c="dimmed" size="sm" visibleFrom="sm" truncate className="brand-org">{org.name}</Text>
          </Group>
          <Menu position="bottom-end" width={240}>
            <Menu.Target>
              <UnstyledButton aria-label="Your account">
                <Group gap="xs" wrap="nowrap">
                  <Avatar color="heron" radius="xl" size={32}>{initials(user.name)}</Avatar>
                  <Stack gap={0} visibleFrom="sm">
                    <Text size="sm" fw={600} lh={1.2}>{user.name}</Text>
                    <Text size="xs" c="dimmed" lh={1.2}>{ROLE_LABEL[user.role]}</Text>
                  </Stack>
                </Group>
              </UnstyledButton>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>Times shown in {tz}</Menu.Label>
              <Menu.Item component={RouterLink} to="/profile" leftSection={<IconUserCircle size={16} />}>Your profile and timezone</Menu.Item>
              <Menu.Item leftSection={<IconLogout size={16} />} onClick={() => void signOut()}>Sign out</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="xs" style={{ borderRight: '1px solid var(--heron-line)' }} aria-label="Main navigation">
        <AppShell.Section grow component={ScrollArea}>
          <Text size="xs" c="dimmed" fw={600} px="sm" pt={4} pb={4} hiddenFrom="sm">{org.name}</Text>
          {visible(WORK).map(link)}
          {admin.length > 0 && (
            <>
              <Text size="xs" c="dimmed" fw={600} px="sm" pt="md" pb={4}>Administration</Text>
              {admin.map(link)}
            </>
          )}
        </AppShell.Section>
        <AppShell.Section className="nav-foot">
          <Text size="xs" c="dimmed" px="sm" py={6}>Times shown in {tz}</Text>
        </AppShell.Section>
      </AppShell.Navbar>
      <AppShell.Main>
        {/* A screen that fails to render shows an error here; the header and navigation keep working. */}
        <ErrorBoundary resetKey={location.pathname}>
          <Outlet />
        </ErrorBoundary>
      </AppShell.Main>
    </AppShell>
  );
}
