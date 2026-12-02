# Обсуждение: recording-sessions-p1-vesnin-context

<!-- Автогенерация yarn ask. Каждый блок ниже — одно обращение к персонажу. -->

## 2026-12-02 08:33 UTC · vesnin

**Контекст:** C:/Users/user190825/AppData/Local/Temp/claude/268664cd37923d2d/76cd8a36-7385-4879-9883-c88a7c362917/scratchpad/p1-ticket.md
**Вопрос:** Ты ведёшь блок p1. До кода: (1) точный состав — колонки Device, таблица MembraneSessionPolicy, чистая функция эффективной политики, двери кабинета (какие ручки, под какой охраной, по образцу политики буфера); (2) что именно и когда шлёт рассылка контекста — всегда эффективную политику или только при изменении, как ведёт себя при отказе session_policy_invalid от сервера записей; (3) что входит в 380 строк, а что отложить блоку формы p2; (4) обязательные зубы с красным входом. Коротко и конкретно.

**Ответ:**

**Конструкция.** Эффективная политика — чистая функция на границе: `binding && membraneRow ? fromMembrane : fromDevice`, где `fromDevice` всегда валиден (defaults в схеме). Второго источника нет: кабинет — истина, fanout — доставка, приёмник в media — копия.

**(1) Состав**
- `Device`: `sessionPolicyEnabled Boolean @default(false)`, `sessionPolicyDurationMinutes Int @default(240)`, `sessionPolicySelectionLimit Int @default(200)`, `sessionPolicyCriterion <enum> @default(loudness-over-floor)`. Enum — существующий, не заводить второй.
- `MembraneSessionPolicy`: как `MembraneBufferPolicy` — `membraneId @unique`, четыре смысловых поля, `binding Boolean @default(false)`, `updatedAt`. Миграция с backfill явной строкой каждой мембране.
- Функция: `explainSessionPolicy({binding, membrane, device})` → `{policy, subject}` — по образцу `explainDevicePolicy`.
- Двери: GET/PATCH по образцу `membrane-downgrade-policy.controller` — мембранная привязка под той же охраной, что buffer; device-поля — через существующую дверь прибора. DTO с диапазонами 30…600 / 1…10000 на входе.

**(2) Fanout**
Шлёт **всегда эффективную** в том же ребре `membrane-context-fanout` → `devices.service`. Не «только при изменении»: приёмник идемпотентен, а дельта-логика создаст второй путь истины. Отказ `session_policy_invalid` — не глотать: эффективная уже провалидирована в кабинете, значит отказ означает расхождение версий; ответ сервера записей логировать и **не** откатывать кабинет (истина остаётся). Повтор — при следующей смене/подписке.

**(3) В 380 строк**
Схема+миграция+backfill, функция+unit, сервис ЧТ/ЗП, контроллер/DTO, расширение payload fanout, ADR-фрагмент. **Не входит** (p2): старт/стоп, будильник конца, алгоритм выборки, папка/кольцо, любые изменения `devices.service` сверх приёма полей.

**(4) Зубы**
- binding on → `subject=membrane`; off → device-поля вернулись **нетронутыми**.
- нет строки мембраны ⇒ binding ложен ⇒ device (в т.ч. defaults).
- defaults: новый прибор — `enabled=false`.
- диапазоны: 29/601, 0/10001 — отказ на DTO.
- payload несёт имена без prefix и без `binding`; при `enabled=false` поля едут, но контур сессий не включается.
- отказ сервера записей не переписывает кабинет.

**Модули:** `schema.prisma`, `migrations/`, `modules/membrane/*`, `pair/membrane-context-fanout.service.ts`. **Рекомендация:** форма годится, ADR-фрагмент — обязателен в этом же PR.

---
