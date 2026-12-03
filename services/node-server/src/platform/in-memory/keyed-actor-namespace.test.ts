import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { InMemoryKeyedActorNamespace } from './keyed-actor-namespace.js';

describe('InMemoryKeyedActorNamespace', () => {
  it('runs same-key requests one at a time in dispatch order', async () => {
    const order: string[] = [];
    const namespace = new InMemoryKeyedActorNamespace<string, string>(() => ({
      async handle(request: string): Promise<string> {
        order.push(`start:${request}`);
        await delay(5);
        order.push(`end:${request}`);
        return request;
      },
    }));

    const first = namespace.dispatch('project-1', 'a');
    const second = namespace.dispatch('project-1', 'b');
    await Promise.all([first, second]);

    expect(order).toEqual(['start:a', 'end:a', 'start:b', 'end:b']);
  });

  it('creates one actor per key and keeps its mutable state between requests', async () => {
    const createdKeys: string[] = [];
    const namespace = new InMemoryKeyedActorNamespace<string, number>((key: string) => {
      createdKeys.push(key);
      let count = 0;
      return {
        async handle(): Promise<number> {
          count += 1;
          return count;
        },
      };
    });

    await namespace.dispatch('project-1', 'one');
    const secondCount = await namespace.dispatch('project-1', 'two');

    expect(createdKeys).toEqual(['project-1']);
    expect(secondCount).toBe(2);
  });

  it('lets requests for different keys proceed in parallel without cross-key locking', async () => {
    let active = 0;
    let peakActive = 0;
    const createdKeys: string[] = [];
    const namespace = new InMemoryKeyedActorNamespace<string, string>((key: string) => {
      createdKeys.push(key);
      return {
        async handle(request: string): Promise<string> {
          active += 1;
          peakActive = Math.max(peakActive, active);
          await delay(8);
          active -= 1;
          return request;
        },
      };
    });

    const left = namespace.dispatch('project-a', 'one');
    const right = namespace.dispatch('project-b', 'two');
    await Promise.all([left, right]);

    expect(createdKeys).toEqual(['project-a', 'project-b']);
    expect(peakActive).toBe(2);
  });
});
