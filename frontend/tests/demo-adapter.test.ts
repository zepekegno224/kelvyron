import { describe, expect, it, vi } from 'vitest';
import { DemoRuntimeAdapter } from '../src/services/demo/demo-adapter';
import { OperationUnavailableError } from '../src/services/api/errors';
import { createAdapter } from '../src/services/runtime/create-adapter';
import { APPROVAL_CLASSES, TASK_STATUSES, VERIFICATION_STATUSES } from '../src/types/domain';

describe('DemoRuntimeAdapter', () => {
  const demo = new DemoRuntimeAdapter();

  it('identifies itself as demo', () => expect(demo.mode).toBe('demo'));

  it('refuses approval decisions and never changes approval state', async () => {
    const before = await demo.listApprovals();
    await expect(demo.decideApproval({ approvalId: before[0].id, decision: 'APPROVE', reason: 'test' })).rejects.toBeInstanceOf(OperationUnavailableError);
    expect(await demo.listApprovals()).toEqual(before);
  });

  it('does not emit a fake live stream', () => {
    const onEvent = vi.fn();
    const onState = vi.fn();
    demo.subscribe(onEvent, onState);
    expect(onState).toHaveBeenCalledWith('unsupported');
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('uses only real domain enums', async () => {
    for (const t of await demo.listTasks()) expect(TASK_STATUSES).toContain(t.status);
    for (const a of await demo.listApprovals()) expect(APPROVAL_CLASSES).toContain(a.class);
    for (const c of (await demo.getSecurityReport()).capabilities) expect(VERIFICATION_STATUSES).toContain(c.status);
  });

  it('includes the 17 runtime agents and does not show every agent as active', async () => {
    const agents = await demo.listAgents();
    expect(agents).toHaveLength(17);
    expect(agents.filter((a) => a.status === 'ACTIVE').length).toBeLessThan(agents.length / 2);
  });

  it('does not show Codex execution as available and never claims authentication', async () => {
    const providers = await demo.listProviders();
    expect(providers.find((p) => p.id === 'codex')?.availability).not.toBe('AVAILABLE');
    expect(providers.some((p) => p.auth === 'AUTHENTICATED')).toBe(false);
    expect((await demo.getSession()).authenticated).toBe(false);
  });

  it('demo is opt-in: the default adapter is the live HTTP adapter', () => {
    expect(createAdapter({}).mode).toBe('live');
    expect(createAdapter({ VITE_BOOTSTRAP_MODE: 'demo' }).mode).toBe('demo');
    expect(() => createAdapter({ VITE_BOOTSTRAP_API_BASE: 'https://evil.example' })).toThrow();
  });
});
