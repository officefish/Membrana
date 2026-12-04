<!-- Сгенерировано: 2026-12-04T06:48:07.412Z (yarn main-day-issue@62d782c0) -->
<!-- Тип: центральная задача дня (MAIN_DAY_ISSUE) — обязательный фокус для человека и агентов -->
<!-- Входы: DAILY_STANDUP, STRATEGY_DAY, DAILY_CODE_REVIEW, registry, активные промпты -->
<!-- angelina {"author":"tarasov","guard":"angelina","readAt":{"STRATEGY_DAY":{"version":"60c0e6b2dd1d2ca221bc02d1db00bef8685a6fbc","digest":"ecc488276eb9fe11b0914b7daa73bcac5752140d671aa835b982cc5158bf0488","versionAt":"2026-12-03T10:43:19+03:00"},"DAILY_STANDUP":{"version":"dba0ce1075e6917d836e7a4c03f680171e49e78f","digest":"ed9d9d20e5815f387f10a483ed7ef011718b47a52e635af565eee39bd164ddd9","versionAt":"2026-12-03T11:13:40+03:00"}}} -->
<!-- Звено канала: provider=xai model=grok-4.5 source=overlay generations=1 -->
<!-- CURRENT_TASK — только вспомогательный буфер, не канон -->
<!-- active в реестре: recording-sessions, node-duty-ready-predicate, session-digest-library-face, dedup-pairs-show-and-wait, obs-sentry-container, logging-observability-contour, chart-list-plugin, plugin-results-payload-pocket, firebat-node-device, frame-holders-reassign-twenty, workflow-examples-marathon, evening-chain-review-predicate, mfcc-compare-sprint, insight-mandate-for-new, llm-procedure-channels, frames-alive-rodchenko, frames-alive-dynin, frames-alive-ozhegov, assets-container, office-stability-emergency, swallow-format-frame-fix, morning-report-completion, generated-docs-quality-criteria, angelina-orchestrator-prompt, research-query-hygiene, detector-scoreboard, scoreboard-dataset-ladder, scoreboard-neural-ladder, scoreboard-panel-publish, dads-benchmark-bridge, morning-ritual-regulation, truth-graph-contour, mf8-sprint-kind, mf4-teeth-sm2, mf3-commands-vs-flag, membrana-device-build-profile, rt-7-priorities-from-registry, rt-4-closure-chain, rt-3-closure-integrity, rt-2-session-extracts, rt-1-manifest-generator, ritual-trust-contour, grp4-graphify-gated, grp3-research-tree-gated, grp2-grants-owner-matrix, graphify-research-tree-panel-sections, detector-metrics-characterization, root-domain-scenarios-docs, membrane-node-runtime-remote, mp7b-rt7-prod-hardening, device-board-three-hosts-2026-06-26, neural-free-tier-dataset-report, vdr-hard-gate, vdr-hg3-trends-benchmark, vdr-hg4-hard-gate-report, studio-capture-adaptation, pcb-d2-multinode, detection-alarm-loop-refactor -->

# MAIN_DAY_ISSUE — 2026-12-04

## Метаданные

| Поле | Значение |
|------|----------|
| `primaryFocusId` | `recording-sessions` |
| `primaryTitle` | Спринт сессий записи прибора: smoke тишины, приёмка p2/r1a/r1b/c1, гейт исполнения |
| `githubIssue` | #2736 |
| `size` | L |
| `promptPath` | `docs/local-sprint/recording-sessions/OPEN.md` |
| `сгенерировано` | 2026-12-04 |

## Магистраль

Продолжение владельческого выбора 03.12: эпик/спринт **recording-sessions** (#2736) — вне top-3 `assets-container` · `chart-list-plugin` · `detection-alarm-loop-refactor`. На утро 04.12 шесть блоков из десяти уже в стволе (s0, p1, m1, m2a, m2, m3 — #2738–#2748); `sessionCleanup` (m3) в стволе, c1 разблокирован; live-флаги tick и purge **выключены**. Обязательный фокус дня — не «новый эпик», а доведение сухого контура до честного гейта исполнения: smoke «`RECORDING_SESSIONS_TICK_ENABLED=false` → полная тишина» на media/office; сверка имени purge-флага с кодом; приёмка product-diff **p2 → r1a → r1b → c1** отдельным проходом (не ритуальный PR и не uncommitted CLOSURE); контракт `sessionCleanup` на странице спринта; к вечеру запись «прогноз ↔ исход» и вердикт гейта исполнения без включения боевых флагов.

**Критерий успеха к вечеру:** есть доказуемая тишина tick при false; p2/r1a/r1b/c1 приняты или явно разрезаны findings по code-diff; CLOSURE/ритуал не выданы за сдачу спринта; оба live-флага false; гейт исполнения либо открыт с зубами, либо честно закрыт списком блокеров на следующий день.

## Подкрепление

- Smoke `RECORDING_SESSIONS_TICK_ENABLED=false` → полная тишина tick на media/office и сверка имени purge-флага с кодом (`SESSION_PURGE_LIVE` vs `SESSION_PURGE_LIVE_ENABLED`); оба live-флага остаются false — без этого гейт исполнения и «сухой показ» не открываем.
- Приёмка product-diff p2/r1a/r1b/c1 отдельным проходом (не #2752/#2753 и не prose CLOSURE) плюс визуал/a11y p2 по `DESIGN.md` (форма мембраны, warning на вкл, без PUT с узла при `binding: true`) — снимает ловушку «ритуал = спринт сдан».

## Перспективные

- После доказанной тишины и приёмки швов — путь к осторожному включению live-флагов lifecycle сессий на не-прод контуре (только по отдельному слову владельца).
- Добор критериев вехи `return-hygiene` (busboy в media/#2623→#2661, Docker Desktop владельца, недельный план PR #2649 + WEEKLY_PLAN_TOKEN) — движение по RETURN_STRATEGY без разморозки недельной стратегии.
- Апгрейд офиса / self-hosted Sentry не раньше оговорённого окна — отдельный контур, не смешивать с recording-sessions.

## Экспериментальные

- Read-only проба: фактическое имя live-флага purge в коде vs канон в доках — drift имён или шум текста.
- Один проход лога media вокруг `blobsFailed: 1` без правок — разовый сбой blob-контура или повторяемый класс на аудио.
- Сверка инварианта «`sessionEnabledAt` пишет только сервер» по diff p1a/s0 без коммита — держится ли зуб или есть тихий обход с клиента.

## Санитарные

- Построчный проход oversized `401d5e11` (+619): findings в cut/журнал; не подмена приёмки product-diff p2/r1/c1.
- `blobsFailed: 1` в media — до нуля или билет; не маскировать зеленью media-only.
- deps-watch: новые high по `tar` + хвост #2611 (cabinet migrate-from-scratch) — зафиксировать, не блок дня.
- Сверка `SESSION_PURGE_LIVE` / `*_ENABLED` с кодом; оба live-флага = false.
- Uncommitted CLOSURE/reviews c1·p2·r1* не смешивать со стволом; долг закрытия карточки реестра после вчерашнего gate pass — назвать, не архивировать «по ритуалу».
- `yarn turbo run lint typecheck test --filter=@membrana/background-media --filter=@membrana/background-office --filter=@membrana/background-cabinet` — зелёный фон перед гейтом.

## Почему это магистраль (таблица обоснования)

| Утверждение | Происхождение | Первоисточник | Свежесть |
|-------------|---------------|---------------|----------|
| Магистраль дня = эпик сессий записи / спринт `recording-sessions`, ручной выбор вне top-3 | сессия | `docs/tasks/main-day-assertions.json` → `sources[0].claim` (owner-choice@chat/magistral-03-12-manual) | 2026-12-03 |
| Тот же выбор зафиксирован гейтом как `magistral: recording-sessions` | снимок-хардкод | `docs/tasks/morning-gates-state.json` (`magistral`, `magistralAuthor: human`, `magistralManual.chosen`) | 2026-12-03 |
| День гейта ≠ день прогона (03.12 ≠ 04.12) → свежесть `no_gate`; расхождение assertions↔gate **не** считается; перечеканка на 04.12 не требовалась правилом У1 | код / план | предикат `magistralFreshness` / проекция assertions («no_gate — день гейта 2026-12-03 ≠ день прогона 2026-12-04») | 2026-12-04 |
| Окно спринта явно протянуто владельцем на 04.12 («что не успеем — на 04.12») | сессия | тот же `sources[0].claim` | 2026-12-03 |
| Не принимать спринт закрытым по ритуалу/CLOSURE; product p2/r1/c1 вне окна ревью; tick/purge не включать | план | `docs/DAILY_CODE_REVIEW.md` (вечер 03.12) + `docs/DAILY_STANDUP.md` (04.12) | 2026-12-03 / 2026-12-04 |
| Top-3 плана дня — кандидаты **без** owner-choice на 04.12; стендап фокус не назначает; синтез из top-3 запрещён при непустом `sources[]` | план | `docs/DAY_PLAN.md`, `docs/DAILY_STANDUP.md`; канон MAIN_DAY (owner-source) | 2026-12-04 |
| Веха горизонта `return-hygiene` — контекст дня, не замена владельческой магистрали | план | `docs/STRATEGY_DAY.md` / `docs/strategy/day-horizon.json` (#592) | 2026-12-04 |

**Счёт голосов по различным первоисточникам:** (1) owner `sources[0]` 03.12 — **решающий** для выбора id; (2) gates-state 03.12 — согласованное отражение того же выбора (коррелировано с (1) по смыслу выбора, дата гейта не сегодня → не перебивает); (3) вечернее code-review 03.12 — независимый процессный голос «как доводить», не «какой эпик»; (4) standup/DAY_PLAN 04.12 — отражения отсутствия *нового* owner-choice, **не** право синтезировать другую магистраль. Итого: **1 владельческий источник выбора** (recording-sessions), N отражений контекста исполнения; top-3 не использовались как выбор.

## Посылки

| Посылка | Маркер | Вердикт |
|---------|--------|---------|
| Контракт `sessionCleanup` описан и читается c1 / пишется m3 | `file:docs/local-sprint/recording-sessions/OPEN.md` | holds (по ревью 03.12) |
| Live tick по умолчанию не должен давать side-effect при false | `symbol:RECORDING_SESSIONS_TICK_ENABLED` (ожидание: false → тишина) | unknown до smoke 04.12 |
| Product-блоки p2/r1a/r1b/c1 нельзя считать принятыми по ритуальным PR #2752/#2753 | окно ревью `60c0e6b2..401d5e11` без product-diff этих блоков | holds |
| Спринт-прогон «gate pass» 03.12 ≠ архив карточки и ≠ выкат live | реестр + standup: карточка не архивирована; флаги false | holds |

Развилка A/B «другой эпик vs recording-sessions» при непустом owner-source **закрыта**: синтез top-3 запрещён. Посылка «работы ещё нет» не используется как основание назначить fusion/DSP.

## Сегодня делаем

1. Прочитать `DAILY_CODE_REVIEW` (03.12), этот MAIN, `OPEN.md` (контракт `sessionCleanup`).
2. Прогнать lint/typecheck/test по `@membrana/background-media`, `background-office`, `background-cabinet`.
3. Зафиксировать smoke-протокол: `RECORDING_SESSIONS_TICK_ENABLED=false` → нет tick side-effect на media/office.
4. Сверить в коде имя purge-флага и значение обоих live-флагов (= false).
5. Принять по **code-diff** (отдельный проход) p2, r1a, r1b, c1 в ратифицированном порядке; p2 — DESIGN/a11y; c1 — только чтение cleanup и `release('cleanup')` при `seq > lastSeenSeq`.
6. Построчно (или cut-журнал) oversized `401d5e11`; не использовать CLOSURE как DoD.
7. Вечер: «прогноз ↔ исход» + вердикт гейта исполнения (открыт с зубами / закрыт блокерами); без включения tick/purge на прод.

## Definition of Done (фокус)

- [ ] Smoke «tick=false → тишина» выполнен и записан (media + office).
- [ ] Имя и состояние purge/tick live-флагов сверены с кодом; оба live = false.
- [ ] p2 принят по diff + DESIGN/a11y (или список блокеров с файлами).
- [ ] r1a и r1b приняты по diff (или явный cut).
- [ ] c1 принят по diff против контракта `sessionCleanup` в `OPEN.md`.
- [ ] Uncommitted CLOSURE не считается сдачей; findings oversized `401d5e11` в журнале/cut.
- [ ] Запись «прогноз ↔ исход» и вердикт гейта исполнения без выката lifecycle на прод.
- [ ] Turbo lint/typecheck/test по media/office/cabinet зелёные или с известными тикетами.

## Сознательно не делаем сегодня

- Не выбираем и не стартуем top-3: `assets-container`, `chart-list-plugin`, `detection-alarm-loop-refactor`.
- Не включаем `RECORDING_SESSIONS_TICK_ENABLED` / `SESSION_PURGE_LIVE*` и не выкатываем lifecycle сессий на прод.
- Не принимаем #2736 «закрытым» по вечернему ритуалу, swallow или prose CLOSURE.
- Не тащим эшелон-0 DSP-бенчмарки (harmonic/cepstral/flux, «Этап 1.A») и не делаем детекцию магистралью; yamnet не переснимаем без смены датасета/fusion.
- Не читаем `STRATEGIC_PLAN_DAY` (17.07) как план; недельную стратегию не размораживаем.
- Не маскируем `blobsFailed: 1` и high `tar` «зеленью ритуала».

## Вторично (если останется время)

- Билет или обнуление `blobsFailed: 1` в media (диагностика без рефакторинга).
- Заметка deps-watch по `tar` + статус хвоста #2611 без полного migrate-from-scratch.

## Зависимости и риски

- **P1:** ложная закрытость — CLOSURE/reviews без product-diff → срыв доверия к гейту (B3/B9).
- **P1:** smoke тишины не пройден → гейт исполнения блок, live не обсуждать.
- **P2:** drift имени `SESSION_PURGE_LIVE(_ENABLED)`; oversized diff без cut; cabinet #2611.
- Блокер выката: нет отдельной приёмки p2/r1/c1 и нет owner-слова на live-флаги.

## Ссылки

- `docs/DAILY_STANDUP.md` (2026-12-04)
- `docs/DAILY_CODE_REVIEW.md` (вечер 2026-12-03)
- `docs/DAY_PLAN.md` / `docs/STRATEGY_DAY.md`
- `docs/tasks/main-day-assertions.json` (`sources[0]`)
- `docs/tasks/morning-gates-state.json`
- `docs/local-sprint/recording-sessions/OPEN.md`
- GitHub #2736 (эпик recording-sessions); связанные #2738–#2748, ритуал #2752/#2753