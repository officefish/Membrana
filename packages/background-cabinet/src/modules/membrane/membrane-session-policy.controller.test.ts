/**
 * Зубы дверей политики сессии (#2736, проверочный проход). Контроллер — тонкая обёртка, зубы держат её
 * обещания: двери под охраной сессии, мембрана и пользователь берутся из СЕССИИ (телом не подменяются),
 * доменный отказ уезжает как есть — `200 { ok:false, reason }`, без исключения.
 * Порчи: взять мембрану из тела → «мембрана — из сессии»; снять `@UseGuards` → «двери под охраной»;
 * бросать на отказе службы → «отказ уезжает как есть».
 */
import { GUARDS_METADATA, HTTP_CODE_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { RequestMethod } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { SessionGuard } from '../../common/guards/session.guard';
import { MembraneSessionPolicyController } from './membrane-session-policy.controller';

const BODY = { enabled: true, durationMinutes: 120, selectionLimit: 300, criterion: 'spectral-variety', binding: true };
const REFUSAL = { ok: false, reason: 'duration_out_of_range' };

function make(answer: unknown = { ok: true }) {
  const membraneService = { getOrCreateMembraneForUser: vi.fn(async () => ({ id: 'membrane-from-session' })) };
  const policy = {
    readMembranePolicy: vi.fn(async () => answer),
    setMembranePolicy: vi.fn(async () => answer),
    readNodePolicy: vi.fn(async () => answer),
    setNodePolicy: vi.fn(async () => answer),
  };
  const controller = new MembraneSessionPolicyController(membraneService as never, policy as never);
  return { controller, membraneService, policy, req: { authUser: { id: 'user-1' } } as never };
}

describe('двери политики сессии', () => {
  it('двери под охраной сессии; адреса и методы — те, что в документе; свой код ответа не задан', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, MembraneSessionPolicyController)).toEqual([SessionGuard]);
    expect(Reflect.getMetadata(PATH_METADATA, MembraneSessionPolicyController)).toBe('v1');
    const proto = MembraneSessionPolicyController.prototype;
    const route = (fn: object) => [Reflect.getMetadata(METHOD_METADATA, fn), Reflect.getMetadata(PATH_METADATA, fn), Reflect.getMetadata(HTTP_CODE_METADATA, fn)];
    expect(route(proto.readMembrane)).toEqual([RequestMethod.GET, 'membranes/me/session-policy', undefined]);
    expect(route(proto.setMembrane)).toEqual([RequestMethod.PUT, 'membranes/me/session-policy', undefined]);
    expect(route(proto.readNode)).toEqual([RequestMethod.GET, 'nodes/:nodeId/session-policy', undefined]);
    expect(route(proto.setNode)).toEqual([RequestMethod.PUT, 'nodes/:nodeId/session-policy', undefined]);
  });

  it('мембрана — из сессии, не из тела: чтение и запись идут по мембране пользователя сессии', async () => {
    const { controller, membraneService, policy, req } = make();
    const forged = { ...BODY, membraneId: 'evil-membrane', userId: 'evil-user' };
    await controller.readMembrane(req);
    await controller.setMembrane(req, forged);
    expect(membraneService.getOrCreateMembraneForUser.mock.calls).toEqual([['user-1'], ['user-1']]);
    expect(policy.readMembranePolicy).toHaveBeenCalledWith('membrane-from-session');
    expect(policy.setMembranePolicy).toHaveBeenCalledWith('membrane-from-session', forged);
  });

  it('двери узла: пользователь — из сессии, узел — из адреса; мембрана службой не создаётся', async () => {
    const { controller, membraneService, policy, req } = make();
    await controller.readNode(req, 'node-7');
    await controller.setNode(req, 'node-7', BODY);
    expect(policy.readNodePolicy).toHaveBeenCalledWith('user-1', 'node-7');
    expect(policy.setNodePolicy).toHaveBeenCalledWith('user-1', 'node-7', BODY);
    expect(membraneService.getOrCreateMembraneForUser).not.toHaveBeenCalled();
  });

  it('доменный отказ уезжает как есть — 200 { ok:false, reason }, не исключением', async () => {
    const { controller, req } = make(REFUSAL);
    expect(await controller.setMembrane(req, { ...BODY, durationMinutes: 601 })).toEqual(REFUSAL);
    expect(await controller.setNode(req, 'node-7', BODY)).toEqual(REFUSAL);
  });
});
