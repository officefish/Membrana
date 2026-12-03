/**
 * Зубы блока «Сессии записи» на карточке узла (p2 #2736). Порчи: запрос за несвязанным узлом → красный;
 * поля при общей политике мембраны → красный; `binding_active` не переводит в вид мембраны → красный;
 * включение без подтверждения → красный.
 *
 * @vitest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { NodeSessionPolicyRead, SessionPolicyView, SetSessionPolicyOutcome } from '@/api/membrane';

import { FORM_RESERVED_HEIGHT, NODE_UNPAIRED_TEXT, NodeSessionPolicyBlock } from './NodeSessionPolicyBlock';

const POLICY: SessionPolicyView = { enabled: false, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' };
const MEMBRANE_POLICY: SessionPolicyView = { enabled: true, durationMinutes: 60, selectionLimit: 50, criterion: 'drone-likeness' };
const own = (over: Partial<SessionPolicyView> = {}): NodeSessionPolicyRead => ({ nodeId: 'n-1', sessionPolicy: { ...POLICY, ...over }, effectiveSessionPolicy: { ...POLICY, ...over }, subject: 'device' });
const shared: NodeSessionPolicyRead = { nodeId: 'n-1', sessionPolicy: POLICY, effectiveSessionPolicy: MEMBRANE_POLICY, subject: 'membrane' };

function mount(views: NodeSessionPolicyRead[], opts: { paired?: boolean; outcome?: SetSessionPolicyOutcome; onOpenMembrane?: () => void } = {}) {
  const reader = vi.fn(async () => views[Math.min(reader.mock.calls.length, views.length) - 1]);
  const writer = vi.fn(async (_nodeId: string, policy: SessionPolicyView): Promise<SetSessionPolicyOutcome> => opts.outcome ?? { ok: true, sessionPolicy: policy, contextSync: { updated: 1, failed: 0 } });
  const ui = (nodeId: string) => <NodeSessionPolicyBlock nodeId={nodeId} paired={opts.paired ?? true} onOpenMembrane={opts.onOpenMembrane} reader={reader} writer={writer} />;
  return { reader, writer, ui, ...render(ui('n-1')) };
}
const submit = () => fireEvent.submit(document.querySelector('form')!);
const fields = () => document.querySelectorAll('input, select, form');

afterEach(cleanup);

describe('NodeSessionPolicyBlock', () => {
  it('несвязанный узел: фраза, полей нет и ни одного запроса', async () => {
    const { reader, writer } = mount([own()], { paired: false });
    await act(async () => undefined);
    expect(screen.getByText(NODE_UNPAIRED_TEXT)).toBeTruthy();
    expect(fields()).toHaveLength(0);
    expect([reader.mock.calls.length, writer.mock.calls.length]).toEqual([0, 0]);
  });

  it('общая политика мембраны: действующая политика словами, полей нет, сохранять нечем', async () => {
    const { writer } = mount([shared]);
    const placeholder = screen.getByRole('status', { name: 'Загрузка политики сессий' });
    expect(placeholder.classList.contains(FORM_RESERVED_HEIGHT)).toBe(true);
    expect(await screen.findByText('Сессии включены: 60 минут, отбор 50 записей, признак — Похожесть на дрон')).toBeTruthy();
    expect(screen.getByText(/Действует общая политика мембраны/).textContent).toContain('в разделе «Мембрана»');
    expect(fields()).toHaveLength(0);
    expect(document.querySelectorAll('button, a, .link, .btn')).toHaveLength(0);
    expect(writer).not.toHaveBeenCalled();
    expect([screen.queryByRole('status'), document.querySelector(`.${FORM_RESERVED_HEIGHT}`)]).toEqual([null, null]);
  });

  it('указатель на карточку мембраны — кнопкой, когда переход подключён', async () => {
    const onOpenMembrane = vi.fn();
    mount([shared], { onOpenMembrane });
    fireEvent.click(await screen.findByRole('button', { name: 'открыть карточку мембраны' }));
    expect(onOpenMembrane).toHaveBeenCalledTimes(1);
  });

  it('своя политика связанного прибора: правка уезжает PUT этого узла, галочки привязки нет', async () => {
    const { reader, writer } = mount([own({ enabled: true })]);
    fireEvent.change(await screen.findByLabelText(/записей/), { target: { value: '5' } });
    expect(document.querySelector('form')!.parentElement!.classList.contains(FORM_RESERVED_HEIGHT)).toBe(true);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('checkbox', { name: /Применить ко всем/ })).toBeNull();
    submit();
    expect((await screen.findByRole('status')).textContent).toContain('сохранена');
    expect(reader.mock.calls).toEqual([['n-1']]);
    expect(writer.mock.calls).toEqual([['n-1', { ...POLICY, enabled: true, selectionLimit: 5 }]]);
  });

  it('включение выкл → вкл: до «Понимаю, включить» PUT нет, после — ровно один', async () => {
    const { writer } = mount([own()]);
    fireEvent.click(await screen.findByRole('switch', { name: 'Сессии записи' }));
    submit();
    expect(screen.getByRole('button', { name: 'Сохранить' }).getAttribute('aria-describedby')).toBe(screen.getByRole('note').id);
    expect(writer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Понимаю, включить' }));
    await waitFor(() => expect(writer.mock.calls).toEqual([['n-1', { ...POLICY, enabled: true }]]));
  });

  it('отказ binding_active при сохранении: блок перечитывает и встаёт в вид общей политики', async () => {
    const { reader } = mount([own({ enabled: true }), shared], { outcome: { ok: false, reason: 'binding_active' } });
    fireEvent.change(await screen.findByLabelText(/записей/), { target: { value: '5' } });
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('не сохранены');
    expect(screen.getByText(/Действует общая политика мембраны/)).toBeTruthy();
    expect(fields()).toHaveLength(0);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it('отказ node_not_paired при сохранении: фраза несвязанного прибора вместо формы', async () => {
    mount([own({ enabled: true })], { outcome: { ok: false, reason: 'node_not_paired' } });
    fireEvent.change(await screen.findByLabelText(/записей/), { target: { value: '5' } });
    submit();
    expect(await screen.findByText(NODE_UNPAIRED_TEXT)).toBeTruthy();
    expect(fields()).toHaveLength(0);
  });

  it('отказ и ошибка узла А не переживают смену узла на том же блоке', async () => {
    const deny = (reason: string) => vi.fn(async (): Promise<SetSessionPolicyOutcome> => ({ ok: false, reason }));
    const refuseOnA = async (ui: (nodeId: string) => JSX.Element) => {
      const { rerender } = render(ui('n-1'));
      fireEvent.change(await screen.findByLabelText(/записей/), { target: { value: '5' } });
      submit();
      return rerender;
    };

    const everPaired = vi.fn(async () => own({ enabled: true }));
    let rerender = await refuseOnA((id) => <NodeSessionPolicyBlock nodeId={id} paired reader={everPaired} writer={deny('node_not_paired')} />);
    expect(await screen.findByText(NODE_UNPAIRED_TEXT)).toBeTruthy();
    rerender(<NodeSessionPolicyBlock nodeId="n-2" paired reader={everPaired} writer={deny('node_not_paired')} />);
    expect(await screen.findByRole('switch')).toBeTruthy();
    expect(screen.queryByText(NODE_UNPAIRED_TEXT)).toBeNull();
    cleanup();

    const boundAfterSave = vi.fn(async () => (boundAfterSave.mock.calls.length === 1 ? own({ enabled: true }) : shared));
    rerender = await refuseOnA((id) => <NodeSessionPolicyBlock nodeId={id} paired reader={boundAfterSave} writer={deny('binding_active')} />);
    expect((await screen.findByRole('alert')).textContent).toContain('не сохранены');
    rerender(<NodeSessionPolicyBlock nodeId="n-2" paired reader={boundAfterSave} writer={deny('binding_active')} />);
    expect(await screen.findByText(/Действует общая политика мембраны/)).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    cleanup();

    const failsOnA = vi.fn(async (nodeId: string) => (nodeId === 'n-1' ? Promise.reject(new Error('сеть')) : own()));
    rerender = render(<NodeSessionPolicyBlock nodeId="n-1" paired reader={failsOnA} />).rerender;
    expect((await screen.findByRole('alert')).textContent).toContain('сеть');
    rerender(<NodeSessionPolicyBlock nodeId="n-2" paired reader={failsOnA} />);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(await screen.findByRole('switch')).toBeTruthy();
  });

  it('устаревшее чтение (узел сменился) в состояние не пишется', async () => {
    let releaseOld!: (view: NodeSessionPolicyRead) => void;
    const reader = vi.fn((nodeId: string) => (nodeId === 'n-1' ? new Promise<NodeSessionPolicyRead>((resolve) => (releaseOld = resolve)) : Promise.resolve(own())));
    const { rerender } = render(<NodeSessionPolicyBlock nodeId="n-1" paired reader={reader} />);
    rerender(<NodeSessionPolicyBlock nodeId="n-2" paired reader={reader} />);
    await screen.findByRole('switch');
    await act(async () => releaseOld(shared));
    expect(screen.queryByText(/Действует общая политика мембраны/)).toBeNull();
  });
});
