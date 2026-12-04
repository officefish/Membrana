<!-- Сгенерировано: 2026-12-04T06:47:07.445Z (yarn standup@62d782c0) -->
<!-- Тип: ежедневный стендап виртуальной команды (daily standup / daily sync) -->
<!-- Входы: VIRTUAL_TEAM_PROMPT, docs/prompts/FFT_METRICS_POTENTIAL_AND_LIMITS.md, STRATEGY_DAY, DAILY_CODE_REVIEW, GitHub Issues (25), packages/temp (0 файлов) -->
<!-- Issues: gh CLI -->
<!-- Источник фокуса: нет (магистраль владельцем не выбрана) -->
<!-- angelina {"author":"tarasov","guard":"angelina","readAt":{"STRATEGY_DAY":{"version":"60c0e6b2dd1d2ca221bc02d1db00bef8685a6fbc","digest":"ecc488276eb9fe11b0914b7daa73bcac5752140d671aa835b982cc5158bf0488","versionAt":"2026-12-03T10:43:19+03:00"}}} -->

## Фокус дня

- Магистраль владельцем ещё не выбрана (owner-choice отсутствует на 2026-12-04); стендап фокус не назначает

## Что сознательно не делаем

- Не выбираем и не стартуем магистраль из top-3 (`assets-container` · `chart-list-plugin` · `detection-alarm-loop-refactor`) — owner-choice на 2026-12-04 нет; фокус подставит скрипт/слово владельца.
- Не включаем `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE*` и не выкатываем lifecycle сессий на прод: без smoke «tick=false → тишина» и отдельной приёмки p2/r1a/r1b/c1 по code-diff (не по ритуальным PR / CLOSURE) гейт исполнения не открываем.
- Не принимаем спринт `recording-sessions` (#2736) закрытым по вечернему ритуалу и uncommitted CLOSURE: product-блоки вне окна ревью; oversized `401d5e11` — только findings/cut, не «сдано».
- Не тащим в день эшелон-0 DSP-бенчмарки (harmonic/cepstral/flux, «Этап 1.A») и не разводим детекцию как магистраль: потолок FFT зафиксирован; yamnet уже в prod-бенчмарке — без смены датасета/fusion не переснимаем free-v1.

---

## Роутинг персон (вычислено из реестра, не моделью)

- **Teamlead** · сила: Нагрузки и связки ролей, вердикты, ритм дня, приоритизация эпиков, приёмка исполнения · ведёт: `mfcc-compare-sprint` · последняя запись журнала: 2026-12-03
- **Архитектор** · сила: Границы модулей и пакетов, контракты, форма решения, цена альтернатив, ADR · ведёт: `recording-sessions` (ещё 24) · последняя запись журнала: 2026-12-03
- **Структурщик** · сила: Сервисы, хуки, сторы, фасады, слабая связанность · ведёт: `firebat-node-device` (ещё 10) · последняя запись журнала: 2026-12-03
- **Математик** · сила: FFT, вейвлеты, спектр — чистые функции · ведёт: `frames-alive-dynin` (ещё 11) · последняя запись журнала: 2026-12-03
- **Музыкант** · сила: Эффекты, Web Audio, 24 bit / 48 kHz · ведёт: `node-duty-ready-predicate` · последняя запись журнала: 2026-12-03
- **Верстальщик** · сила: Презентационный UI по `DESIGN.md`, React/TS, a11y, адаптив · ведёт: `session-digest-library-face` (ещё 7) · последняя запись журнала: 2026-12-03

> Сила — из таблицы ролей `VIRTUAL_TEAM_PROMPT.md`; задача — из `registry.json`
> (`leadPersona`/`supportPersonas`); provenance — дата последней записи журнала персоны.
> Самооценка полезности во вход НЕ входит: вход роутинга — только объективный факт.

<details><summary>Нормы команды (дисциплина, честность, код-стайл, таланты)</summary>

Канон — [`docs/virtual-team/STANDUP_NORMS.md`](../virtual-team/STANDUP_NORMS.md). Стендап на него **ссылается, не копирует**.

</details>