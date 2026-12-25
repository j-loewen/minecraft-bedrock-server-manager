import { Group, Text } from '@mantine/core';
import { APP_NAME } from '@bedrock/shared';

export function Logo({ height = 28 }: { height?: number }) {
  return (
    <Group gap={height * 0.3} wrap="nowrap">
      <img src="/favicon.svg" alt="" width={height} height={height} draggable={false} style={{ display: 'block' }} />
      <Text fw={700} fz={height * 0.62} lh={1} style={{ whiteSpace: 'nowrap' }}>
        {APP_NAME}
      </Text>
    </Group>
  );
}
