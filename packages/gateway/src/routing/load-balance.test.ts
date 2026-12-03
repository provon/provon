import { describe, expect, it } from 'vitest';
import { GatewayLoadBalancer } from './load-balance.js';

describe('GatewayLoadBalancer', () => {
  it('returns the original order when load balance is disabled', () => {
    const lb = new GatewayLoadBalancer();
    expect(lb.order('k', ['a', 'b', 'c'], { enabled: false, strategy: 'round-robin' })).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('rotates round-robin starting indices per call within the same key', () => {
    const lb = new GatewayLoadBalancer();
    const policy = { enabled: true, strategy: 'round-robin' as const };
    expect(lb.order('k', ['a', 'b', 'c'], policy)).toEqual(['a', 'b', 'c']);
    expect(lb.order('k', ['a', 'b', 'c'], policy)).toEqual(['b', 'c', 'a']);
    expect(lb.order('k', ['a', 'b', 'c'], policy)).toEqual(['c', 'a', 'b']);
    expect(lb.order('k', ['a', 'b', 'c'], policy)).toEqual(['a', 'b', 'c']);
  });

  it('keeps round-robin counters independent across keys', () => {
    const lb = new GatewayLoadBalancer();
    const policy = { enabled: true, strategy: 'round-robin' as const };
    expect(lb.order('k1', ['a', 'b'], policy)).toEqual(['a', 'b']);
    expect(lb.order('k2', ['a', 'b'], policy)).toEqual(['a', 'b']);
    expect(lb.order('k1', ['a', 'b'], policy)).toEqual(['b', 'a']);
  });

  it('uses the injected random source for the random strategy', () => {
    const lb = new GatewayLoadBalancer(() => 0.5);
    expect(lb.order('k', ['a', 'b', 'c', 'd'], { enabled: true, strategy: 'random' })).toEqual([
      'c',
      'd',
      'a',
      'b',
    ]);
  });

  it('returns the original order when there is at most one item', () => {
    const lb = new GatewayLoadBalancer();
    expect(lb.order('k', ['only'], { enabled: true, strategy: 'round-robin' })).toEqual(['only']);
    expect(lb.order('k', [], { enabled: true, strategy: 'round-robin' })).toEqual([]);
  });
});
