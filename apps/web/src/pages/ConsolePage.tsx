import { memo, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Navigate } from '@tanstack/react-router';
import { Button, Group, Text, TextInput, Title } from '@mantine/core';
import { IconBolt, IconSend } from '@tabler/icons-react';
import { useTranslation } from 'react-i18next';
import type { LogLine } from '@bedrock/shared';
import { useCan } from '../auth';
import { QuickActions } from '../components/QuickActions';
import { useCommand, useLog, useServer } from '../data';
import { clockTime } from '../lib/format';

const Line = memo(function Line({ line }: { line: LogLine }) {
  return (
    <div data-level={line.level} data-kind={line.kind}>
      <Text span inherit c="dimmed">{clockTime(line.at)} </Text>
      {line.kind === 'command' ? `${line.user} › ${line.text}` : line.text}
    </div>
  );
});

export function ConsolePage() {
  const { t } = useTranslation();
  const can = useCan();
  const { data: server } = useServer();
  const { data: lines } = useLog();
  const send = useCommand();
  const [command, setCommand] = useState('');
  const [quick, setQuick] = useState(false);
  const history = useRef<string[]>([]);
  /** Position in the history while going through it; its length = the new command. */
  const at = useRef(0);
  const log = useRef<HTMLDivElement>(null);
  /** Follow new lines, unless the user scrolled up to read. */
  const follow = useRef(true);

  useLayoutEffect(() => {
    if (follow.current) log.current?.scrollTo(0, log.current.scrollHeight);
  }, [lines]);

  if (!can('console')) return <Navigate to="/" />;
  const running = server?.state === 'running';

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const text = command.trim();
    if (!text) return;
    follow.current = true;
    send.mutate(text, {
      onSuccess: () => {
        if (history.current.at(-1) !== text) history.current.push(text);
        at.current = history.current.length;
        setCommand('');
      },
    });
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    at.current = Math.min(history.current.length, Math.max(0, at.current + (e.key === 'ArrowUp' ? -1 : 1)));
    setCommand(history.current[at.current] ?? '');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', gap: 'var(--mantine-spacing-sm)' }}>
      <Group justify="space-between">
        <Title order={2}>{t('nav.console')}</Title>
        <Button variant="default" leftSection={<IconBolt size={16} />} disabled={!running} onClick={() => setQuick((q) => !q)}>{t('quick.title')}</Button>
      </Group>
      <QuickActions opened={quick && running} onClose={() => setQuick(false)} />
      <div
        ref={log}
        className="console-log"
        role="log"
        tabIndex={0}
        aria-label={t('console.log')}
        onScroll={(e) => {
          const el = e.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {lines?.length === 0 && <Text span inherit c="dimmed">{t('console.empty')}</Text>}
        {lines?.map((line) => <Line key={line.id} line={line} />)}
      </div>
      <form onSubmit={submit}>
        <Group gap="xs" wrap="nowrap">
          <TextInput
            flex={1}
            aria-label={t('console.command')}
            placeholder={running ? t('console.placeholder') : t('console.notRunning')}
            disabled={!running}
            value={command}
            onChange={(e) => setCommand(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            autoComplete="off"
            spellCheck={false}
            maxLength={1000}
          />
          <Button type="submit" disabled={!running} loading={send.isPending} leftSection={<IconSend size={16} />}>{t('console.send')}</Button>
        </Group>
      </form>
    </div>
  );
}
