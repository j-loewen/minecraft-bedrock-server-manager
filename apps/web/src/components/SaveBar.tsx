import type { ReactNode } from 'react';
import { Card, Group } from '@mantine/core';

/** Stays in view at the bottom while there is something to save. */
export function SaveBar({ children }: { children: ReactNode }) {
  return (
    <Card withBorder shadow="md" p="sm" style={{ position: 'sticky', bottom: 0, zIndex: 2 }}>
      <Group justify="space-between">{children}</Group>
    </Card>
  );
}
