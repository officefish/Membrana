/**
 * Зубы чистой логики формы политики сессии (p2 #2736). Порчи: граница сдвинута → красный; отказ
 * сервера лёг не у своего поля → красный; неизвестная причина молчит → красный; включение без
 * подтверждения → красный.
 */
import { describe, expect, it } from 'vitest';

import { denyAt, draftFromPolicy, isDirty, needsEnableConfirm, toPolicy, validateDraft } from './sessionPolicyForm';

const POLICY = { enabled: false, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' };
const draft = (over: Partial<ReturnType<typeof draftFromPolicy>> = {}) => ({ ...draftFromPolicy(POLICY, false), ...over });

describe('sessionPolicyForm', () => {
  it('границы сервера ловятся у своего поля; края — годны', () => {
    for (const bad of ['29', '601', '', '45.5', 'abc']) expect(Object.keys(validateDraft(draft({ durationMinutes: bad })))).toEqual(['durationMinutes']);
    for (const bad of ['0', '10001', '-1']) expect(Object.keys(validateDraft(draft({ selectionLimit: bad })))).toEqual(['selectionLimit']);
    expect(Object.keys(validateDraft(draft({ criterion: 'constructor' })))).toEqual(['criterion']);
    expect(validateDraft(draft({ durationMinutes: '30', selectionLimit: '10000' }))).toEqual({});
    expect(validateDraft(draft({ durationMinutes: '600', selectionLimit: '1' }))).toEqual({});
  });

  it('на сервер едут числа и четыре поля; черновик с ошибкой не собирается', () => {
    expect(toPolicy(draft({ enabled: true, durationMinutes: '45', binding: true }))).toEqual({ ...POLICY, enabled: true, durationMinutes: 45 });
    expect(toPolicy(draft({ selectionLimit: '0' }))).toBeNull();
    expect(toPolicy(draft({ criterion: 'loudest-first' }))).toBeNull();
  });

  it('отказ сервера ложится у своего поля, прочие и неизвестные — в общий алерт', () => {
    expect(denyAt('duration_out_of_range').durationMinutes).toContain('от 30 до 600');
    expect(denyAt('selection_limit_out_of_range').selectionLimit).toContain('от 1 до 10000');
    expect(denyAt('unknown_criterion').criterion).toBeTruthy();
    for (const reason of ['enabled_invalid', 'binding_invalid', 'binding_active', 'node_not_paired']) {
      expect(Object.keys(denyAt(reason))).toEqual(['form']);
      expect(denyAt(reason).form).not.toContain(reason);
    }
    expect(denyAt('brand_new_reason').form).toBe('Неизвестная причина отказа: brand_new_reason');
  });

  it('«изменено» и подтверждение: только переход выкл → вкл', () => {
    expect(isDirty(draft(), draft())).toBe(false);
    expect(isDirty(draft({ binding: true }), draft())).toBe(true);
    expect(needsEnableConfirm(draft(), draft({ enabled: true }))).toBe(true);
    expect(needsEnableConfirm(draft({ enabled: true }), draft({ enabled: true, durationMinutes: '60' }))).toBe(false);
    expect(needsEnableConfirm(draft({ enabled: true }), draft({ enabled: false }))).toBe(false);
  });
});
