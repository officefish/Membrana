# Membrana Local Sprint OPEN: recording-sessions

| Поле | Значение |
|------|----------|
| Sprint | `recording-sessions` |
| Procedure | `membrana-local-sprint` |
| Registry epic | `recording-sessions` |
| GitHub Issue | [#2736](https://github.com/officefish/Membrana/issues/2736) |
| Prompt | [`EPIC_RECORDING_SESSIONS.md`](../../meeting/device-recording-sessions/EPIC_RECORDING_SESSIONS.md) |
| Cut | [`recording-sessions.json`](../../sprint/cut/recording-sessions.json) |
| Lead | vesnin |
| Support | tarasov · dynin · ozhegov · rodchenko · kuryokhin |
| Status | нарезка ратифицирована владельцем 02.12; исполнение начато |

## Зачем

Заседание `device-recording-sessions` (закрыто 21.11, PR #2730) решило, как прибор пишет звук
сутками: сессиями по нескольку часов, с отбором лучшего в библиотеку и освобождением буфера.
Магистраль дня 02.12 — выбор владельца.

## Блоки

| Блок | Lead | Статус | Выход |
|------|------|--------|-------|
| `s0-media-session-carriers` | tarasov | ждёт | вся схема сервера записей для сессий, флаги, приём политики |
| `p1-cabinet-session-policy` | vesnin | ждёт | политика в кабинете, привязка, доставка |
| `m1-session-lifecycle-and-tick` | tarasov | ждёт | открытие и просьба закрытия, тик office под флагом |
| `m2a-shared-selection` | dynin | ждёт | общая функция выборки, поведение понижения тарифа прежнее |
| `m2-session-close-runner-dry` | dynin | ждёт | закрытие в сухом ходе |
| `m3-session-doors` | ozhegov | ждёт | двери `current` / `resolve`, источник `sessionCleanup` |
| `p2-cabinet-session-policy-form` | rodchenko | ждёт | форма политики в кабинете |
| `r1a-session-folder` | dynin | ждёт | папка сессии |
| `r1b-session-ring-dry` | dynin | ждёт | кольцо в сухом ходе |
| `c1-client-session-cleanup` | kuryokhin | ждёт | прибор читает признак очистки |

## Ратификация

Резчик `vesnin` прогнал контекст дважды (`docs/discussions/recording-sessions-vesnin-cut-context.md`):
первый вердикт «режу иначе», правки внесены, второй — «режу так». Владелец сказал «ратифицирую»
02.12; отметку поставил инструмент (`sprint:cut --ratify`), нарезка читается как контракт.

## Границы

- Всё в сухом ходе; боевое включение — отдельным словом владельца после показа сухого прогона.
- Удаление записей до сессий (А1) — после показа владельцу, вне этого спринта.
- Локальный сервер, события обнаружения, многоканальный звук — вне спринта.
- Выкатки — руками владельца.
