# Membrana Local Sprint OPEN: recording-sessions-live

| Поле | Значение |
|------|----------|
| Эпик | [#2736](https://github.com/officefish/Membrana/issues/2736) · [`EPIC_RECORDING_SESSIONS.md`](../../meeting/device-recording-sessions/EPIC_RECORDING_SESSIONS.md) |
| План | [`recording-sessions-live.json`](../../sprint/cut/recording-sessions-live.json) — резчик vesnin, ратифицирован владельцем 04.12 (перератификация того же дня: начало окна 14:00 → 11:00, ошибка ведущей в черновике) |
| Окно | 04.12 11:00 — 08.12 21:00 |
| Следы | [`execution-traces.jsonl`](./execution-traces.jsonl) |
| Предыдущий этап | [`recording-sessions/CLOSURE.md`](../recording-sessions/CLOSURE.md) |

## Зачем

Первый этап собрал машину сессии в сухом ходе. Без фаз переноса, удаления и сверки (M3 П4–П6, П10, П13, П14)
боевой режим включить нельзя; кольцо закрыто предохранителем, пока шаг `move` не привязан.

## Блоки (строго по порядку, один блок — один PR ≤ 400 строк с тестами)

1. `t1a-postgres-folder-lock` (tarasov) — замок папки на настоящем Postgres.
2. `t1b-postgres-pin-race` (tarasov) — пометка во время сноса отменяет снос.
3. `v1-move-phase` (dynin) — перенос в папку сессии; нет места → пауза `no_space`.
4. `v2a-delete-rows` (dynin) — удаление строк остатка с перепроверкой пометки.
5. `v2b-delete-files` (dynin) — файлы без живых ссылок, повтор безопасен.
6. `v3-verify-phase` (dynin) — «освобождение подтверждено», признак `sessionCleanup`.
7. `v4-drop-unplaced` (ozhegov) — ручной выход «удалить невлезшее».

## Границы

Всё под выключенными `SESSION_PURGE_LIVE_ENABLED` и `RECORDING_SESSIONS_TICK_ENABLED`; выкатка, включение ключей и
показ пробного прогона на приборе — только словом владельца.

## День 1 — 04.12

- Решение владельца 03.12 о записях при выключенных сессиях — в стволе (#2768) и в эпике (вне нарезки).
- Тишина тика при выключенном флаге — доказана существующим зубом `recording-sessions-tick.scheduler.test.ts`
  (с красным двойником при включённом флаге) и умолчанием в `env.schema.test.ts`; на проде кода тика нет — после
  первого этапа ничего не выкачено.
