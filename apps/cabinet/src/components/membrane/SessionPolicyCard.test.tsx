/**
 * Зубы карточки «Сессии записи» (p2 #2736). Порчи: PUT до «Понимаю, включить» → красный; выключение
 * спрашивает подтверждение → красный; отказ сервера не у поля → красный; ошибка чтения без повтора → красный.
 *
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { MembraneSessionPolicyRead, SetSessionPolicyOutcome } from '@/api/membrane';

import { SessionPolicyCard } from './SessionPolicyCard';
import { ENABLE_WARNING } from './sessionPolicyForm';

const POLICY = { enabled: false, durationMinutes: 240, selectionLimit: 200, criterion: 'loudness-over-floor' };
const SYNC = { updated: 1, failed: 0 };
const read = (over: Partial<MembraneSessionPolicyRead> = {}): MembraneSessionPolicyRead => ({ sessionPolicy: POLICY, binding: false, isDefault: false, ...over });

async function mount(view: MembraneSessionPolicyRead, outcome?: SetSessionPolicyOutcome) {
  const writer = vi.fn(async (policy: typeof POLICY, binding: boolean): Promise<SetSessionPolicyOutcome> => outcome ?? { ok: true, sessionPolicy: policy, binding, contextSync: SYNC });
  render(<SessionPolicyCard reader={async () => view} writer={writer} />);
  const toggle = await screen.findByRole<HTMLInputElement>('switch', { name: 'Сессии записи' });
  return { writer, toggle, minutes: screen.getByLabelText<HTMLInputElement>(/минут/), count: screen.getByLabelText<HTMLInputElement>(/записей/) };
}
const submit = () => fireEvent.submit(document.querySelector('form')!);

afterEach(cleanup);

describe('SessionPolicyCard', () => {
  it('умолчания при isDefault: выключено, 240 / 200, пометка; предупреждения нет', async () => {
    const { toggle, minutes, count } = await mount(read({ isDefault: true }));
    expect([toggle.checked, minutes.value, count.value]).toEqual([false, '240', '200']);
    expect(screen.getByLabelText<HTMLSelectElement>('Признак отбора').selectedOptions[0].textContent).toBe('Превышение над фоном');
    expect(screen.getByText(/показаны значения по умолчанию/)).toBeTruthy();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('включение: три факта, до «Понимаю, включить» PUT нет; после — ровно один, с верным телом', async () => {
    const { writer, toggle, minutes } = await mount(read());
    fireEvent.click(toggle);
    fireEvent.change(minutes, { target: { value: '90' } });
    for (const fact of ENABLE_WARNING) expect(screen.getByRole('note').textContent).toContain(fact);
    expect(document.activeElement).toBe(document.body);
    submit();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Сохранить' }).disabled).toBe(true);
    expect(writer).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Понимаю, включить' }));
    expect((await screen.findByRole('status')).textContent).toContain('сохранена');
    expect(writer.mock.calls).toEqual([[{ ...POLICY, enabled: true, durationMinutes: 90 }, false]]);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('выключение и правка включённой — без подтверждения; привязка уезжает и возвращается', async () => {
    const { writer, toggle } = await mount(read({ sessionPolicy: { ...POLICY, enabled: true }, binding: true }));
    const binding = screen.getByRole<HTMLInputElement>('checkbox', { name: /Применить ко всем приборам/ });
    expect(binding.checked).toBe(true);
    fireEvent.click(toggle);
    fireEvent.click(binding);
    expect(screen.queryByRole('note')).toBeNull();
    submit();
    await waitFor(() => expect(writer.mock.calls).toEqual([[POLICY, false]]));
    await waitFor(() => expect(binding.checked).toBe(false));
  });

  it('29 / 601 и 0 / 10001 ловятся у своего поля без PUT', async () => {
    const { writer, minutes, count } = await mount(read({ sessionPolicy: { ...POLICY, enabled: true } }));
    for (const [m, c] of [['29', '0'], ['601', '10001']]) {
      fireEvent.change(minutes, { target: { value: m } });
      fireEvent.change(count, { target: { value: c } });
      submit();
      for (const input of [minutes, count]) {
        expect(input.getAttribute('aria-invalid')).toBe('true');
        expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toMatch(/от (30 до 600|1 до 10000)/);
      }
    }
    expect(writer).not.toHaveBeenCalled();
  });

  it('отказ сервера: duration_out_of_range — у минут; неизвестная причина — общий алерт', async () => {
    const first = await mount(read({ sessionPolicy: { ...POLICY, enabled: true } }), { ok: false, reason: 'duration_out_of_range' });
    fireEvent.change(first.count, { target: { value: '5' } });
    submit();
    await waitFor(() => expect(first.minutes.getAttribute('aria-invalid')).toBe('true'));
    expect(document.getElementById(first.minutes.getAttribute('aria-describedby')!)?.textContent).toContain('от 30 до 600');
    expect(first.count.getAttribute('aria-invalid')).toBeNull();
    cleanup();
    const second = await mount(read({ sessionPolicy: { ...POLICY, enabled: true } }), { ok: false, reason: 'from_the_future' });
    fireEvent.change(second.count, { target: { value: '5' } });
    submit();
    expect((await screen.findByRole('alert')).textContent).toContain('from_the_future');
  });

  it('ошибка чтения — алерт с «Повторить»; повтор читает заново', async () => {
    const reader = vi.fn<() => Promise<MembraneSessionPolicyRead>>().mockRejectedValueOnce(new Error('сеть')).mockResolvedValue(read());
    render(<SessionPolicyCard reader={reader} writer={vi.fn()} />);
    expect(screen.getByLabelText('Загрузка политики сессий')).toBeTruthy();
    expect((await screen.findByRole('alert')).textContent).toContain('сеть');
    fireEvent.click(screen.getByRole('button', { name: 'Повторить' }));
    expect(await screen.findByRole('switch')).toBeTruthy();
    expect(reader).toHaveBeenCalledTimes(2);
  });
});
