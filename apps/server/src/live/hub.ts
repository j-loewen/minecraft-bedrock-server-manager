import type { FastifyRequest } from 'fastify';
import { TAB_HEADER, type LiveArea, type LiveEvent, type Permission } from '@bedrock/shared';

interface Client {
  userId: string;
  /** Browser tab of this stream; that tab is not sent hints about its own changes. */
  tab: string | undefined;
  can(permission: Permission): boolean;
  send(data: string): void;
  end(): void;
}

/** In-memory fan-out of live events to the open event streams. */
export class LiveHub {
  private clients = new Set<Client>();

  add(client: Client) {
    this.clients.add(client);
  }

  remove(client: Client) {
    this.clients.delete(client);
  }

  publish(event: LiveEvent, opts: { originTab?: string; userId?: string; permission?: Permission } = {}) {
    const data = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of this.clients) {
      if (opts.userId && client.userId !== opts.userId) continue;
      if (opts.originTab && client.tab === opts.originTab) continue;
      if (opts.permission && !client.can(opts.permission)) continue;
      client.send(data);
    }
  }

  /**
   * Ends a user's streams after their role or permissions changed (or the account is gone): a
   * stream keeps the rights it was opened with, and browsers connect again by themselves.
   */
  endUser(userId: string) {
    for (const client of [...this.clients]) if (client.userId === userId) client.end();
  }

  closeAll() {
    for (const client of [...this.clients]) client.end();
    this.clients.clear();
  }
}

const tabOf = (value: unknown) => (typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : undefined);
export const originTab = (req: FastifyRequest) => tabOf(req.headers[TAB_HEADER]);
export const streamTab = (req: FastifyRequest) => tabOf((req.query as { tab?: unknown } | undefined)?.tab);

/** Tell every open app that something in an area changed, except the tab that made the change. */
export const publishChange = (req: FastifyRequest, area: LiveArea) =>
  req.server.live.publish({ kind: 'changed', area }, { originTab: originTab(req) });

/** Tell a user's other tabs and devices that their account changed. */
export const publishMe = (req: FastifyRequest, userId: string) =>
  req.server.live.publish({ kind: 'me' }, { originTab: originTab(req), userId });
