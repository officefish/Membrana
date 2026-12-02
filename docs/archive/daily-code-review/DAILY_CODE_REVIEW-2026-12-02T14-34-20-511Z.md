<!-- Сгенерировано: 2026-12-02T14:34:20.305Z (yarn code-review; daily, llm-xai) -->

> Контур ревью (rt-8):
> Режим: работа дня
> Precision: exact
> Период: 4e6b260aea7e2441e3b5cdbbf9f5e8844fca4c63^..659f088e8eb5d2ce68d361666746e79bf942f08d (15 коммит(ов))
> ⚠ Oversized (>400 строк, дифф не развёрнут — ревьюить отдельно): 4e6b260a #2735 (414), 78217c77 #2738 (523), 4bcb53a9 #2740 (470), 24af784a #2746 (424), 5a8cb5fb #2748 (414), ce7a2be2 #2749 (559), 659f088e (629)

---

Tier: T2

**[vesnin]:** Веду дневной контур. Магистраль `recording-sessions` (#2736 OPEN) реально сдвинута: нарезка ратифицирована, s0/p1/m1a/m1b и CI-зубы миграций в MERGED; боевые флаги по умолчанию выкл. — машина не включилась сама. Антипаттерны бестиария: B6 на CI миграций не вижу (накат + `migrate diff --exit-code`, у cabinet честно зафиксирован долг #2611); B9/B10 в cut/OPEN — носители есть (`recording-sessions.json`, registry). **P1 (процесс):** шесть oversized без развёрнутого диффа в daily (`#2735` 414, `#2738` 523, `#2740` 470, `#2746` 424, `#2748` 414, `#2749` 559, хвост 629) — полный аудит схемы/p1/поздних блоков этим прогоном **не закрыт**; зубы s0 из контекста Тарасова сверять точечно, не «по титулу MERGED». Шов office→media tick и lifecycle m1a по развёрнутому диффу — форма M3/ADR-0032 Р2 соблюдена. Вердикт дня: **пропуск в ствол уже влитого** при зелёном CI; **не пропуск** слепого «s0/p1 ок» без отдельного прохода oversized. Завтра: m2a/m2/r1* не раздувать >400; `SESSION_PURGE_LIVE` / tick не включать без слова владельца.

**[Teamlead]:** День — старт спринта + несущие блоки, не «общий рефакторинг». Риски на утро: (1) ревью-долг oversized s0/p1 и поздних MERGED; (2) параллель p∥m только в разных пакетах, `membrane-context-fanout` — владелец p1; (3) c1 не начинать до источника `sessionCleanup` (m3).  
Утро: прочитать этот `DAILY_CODE_REVIEW`;  
`yarn turbo run lint typecheck test --filter=@membrana/background-media --filter=@membrana/background-office --filter=@membrana/background-cabinet`;  
при касании prisma — убедиться, что PR-пути задели `media-migrations` / `cabinet-migrations`;  
`yarn sprint:gate` (если в ритме блока) по cut `recording-sessions`. Smoke: tick при `RECORDING_SESSIONS_TICK_ENABLED=false` — полная тишина.

**[Архитектор]:** Границы верные: схема/носители → политика кабинета (истина) → копия на media рассылкой → lifecycle в media → будильник только office. `sessionCleanup: null` в s0 как провод, значение из m3 — стрелка s0→m3→c1 держится. p2 после m3 в cut — не опережать дверь формой. Второго источника истины по `sessionPolicy*` не плодить.

**[Структурщик]:** m1a/m1b: модули тонкие, `ApiTokenGuard` на двери tick, состояние не в памяти процесса (updateMany/лиз/seq). Тесты рядом с красным входом (перезапись причины, граница срока, живой лиз, overlap, токен не в логе) — C7/C9. C1: циклов media↔office в развёрнутом нет. C8: `Logger`, не `console.log`. Oversized s0/p1 по файлам зоны cut — в этом daily не верифицированы построчно.

**[Математик]:** Чистые `openBlocker` / `closeRequestsFor` / `snapshotOf` — без UI и без побочных эффектов; срок = `startedAt + duration`, не «время тика». Коллизия `(deviceId,seq)` — один retry, затем skip, не throw. JSON ответа tick в try — ок. На m2a: вынос выборки без смены поведения downgrade — зуб «старые тесты зелёные без правок» обязателен.

**[Музыкант]:** Продуктовый DSP/Web Audio в развёрнутом диффе не тронут. Контур прибора (c1, hold/`sessionCleanup`) ещё впереди — не смешивать с lifecycle. Флаги тика и live-purge выкл. — правильно для сухого хода.

**[Верстальщик]:** UI-формы p2 в развёрнутом куске дня нет (только docs/двери API). Когда p2: DESIGN.md, a11y, предупреждение про удаление остатка буфера, границы 30–600 — без бизнес-логики в JSX.

Итоговый артефакт: `docs/DAILY_CODE_REVIEW.md` (вечер 2026-12-02, контур recording-sessions + CI миграций + m1)  
Definition of Done (утро): зелёные `lint typecheck test` по media/office/cabinet; tick-флаг выкл.; нет сюрприза `sessionCleanup` до m3; backlog — точечная сверка oversized `#2738`/`#2740`/хвоста с зубами s0 (PATCH ranges, `sessionEnabledAt` только сервер, unique seq, flags default false).  
Риски: **P1** — непросмотренные oversized уже в main; **P1** — #2611 цепочка cabinet с нуля всё ещё вне зуба; **P2** — estimate m2/r1b = 400, снова oversized. P0 по развёрнутому m1/CI — нет.