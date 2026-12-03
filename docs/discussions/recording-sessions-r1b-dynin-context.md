# Обсуждение: recording-sessions-r1b-dynin-context

<!-- Автогенерация yarn ask. Каждый блок ниже — одно обращение к персонажу. -->

## 2026-12-03 08:43 UTC · dynin

**Контекст:** C:/Users/user190825/AppData/Local/Temp/claude/268664cd37923d2d/76cd8a36-7385-4879-9883-c88a7c362917/scratchpad/r1-ticket.md
**Вопрос:** Прогон по r1b (кольцо в сухом ходе). До кода, коротко и конкретно: (1) чистая функция плана кольца — вход, выход, формулы need и free (need только по пробам, ещё лежащим в буфере), порядок жертв, пропуск папок с помеченными, условие остановки; (2) что именно пишется в задание в сухом ходе и в какой момент (сразу после выборки), как это видно человеку через дверь current без утечки идентификаторов; (3) серверный двойник isPinnedByHuman для условия удаления в базе — как выразить в запросе, чтобы совпадал с функцией из библиотеки (зуб эквивалентности); (4) код вытеснения под ключом (в этом спринте не исполняется): снимок → deleteMany с условием «ещё в этой папке И не помечена» и сверкой count → строка коллекции → файлы с доказательством только для путей без ссылок; отказ снятия строк → пауза «закрытие не удалось»; (5) разрез на два PR заранее (потолок 400 строк с тестами каждый): что в первом, что во втором; (6) обязательные зубы с красным входом.

**Ответ:**

**(1) План кольца — чистая функция.**

- Вход: `{ limitBytes, usedBytes, selectedIds, samples: Array<{id, sizeBytes, folderId|collectionId, inBuffer:boolean, isPinnedByHuman:boolean}>, victims: Array<{sessionId, collectionId, closedAt, samples:[...]}> }`.
- `need = Σ sizeBytes(s ∈ selectedIds ∪ pinned, inBuffer)` — двойная защита от двойного счёта: уже перенесённые `moveBatch` сидят в `usedBytes` и `inBuffer=false`.
- `free = limitBytes − usedBytes`.
- Жертвы: фильтр `folderOf(session) ∧ sessionId ≠ current`, сортировка по `closedAt` ASC; папка с любой `isPinnedByHuman` → в `skipped`, следующая.
- Остановка: `need ≤ free` достигнуто **или** жертвы исчерпаны → статус `satisfied | no_space` (последний = пауза «нет места», без нового состояния).
- Выход: `{ need, free, taken: [{victimSessionId, collectionId, sampleIds, bytes}], skipped: [{victimSessionId, collectionId, pinnedSampleIds}] }`. Детерминированно, без времени/счётчиков внутри.

**(2) Что и когда пишется в сухом ходе.** Сразу после шага `select`, до `folder`: `job.ringSkipped` и новый блок `plan` (need, free, taken-идентификаторы, skipped). В режиме `SESSION_PURGE_LIVE_ENABLED=false` — только запись, никаких `deleteMany`/`removeWithProof`. Наружу через `GET current`: `ring: { evicted: number, skippedPinned: number, deadLetter: number }` — **только счётчики**, без sessionId/collectionId/sampleIds. Наружу не выходит ни один идентификатор папки или пробы.

**(3) Серверный двойник `isPinnedByHuman`.** Два места:
- SQL-предикат для `deleteMany`: `sessions/samples` ... `WHERE id IN (…) AND sessionId IS NULL AND samples.pinnedByHuman = true` — при условии удаления **в самом запросе**: `… AND NOT EXISTS (SELECT 1 FROM samples s2 WHERE s2.sessionId = s.id AND s2.pinnedByHuman = true)`.
- Зуб эквивалентности: одна и та же фикстура (N проб, k помеченных) прогоняется через `isPinnedByHuman(s)` (чистая функция из `ML/buffer-cleanup.ts`) и через SQL-предикат `SELECT count(*) … WHERE …isPinned…`; `assert.equal`. Красный вход: в фикстуре k≥1 и k=0 — обе ветки.

**(4) Код вытеснения (под ключ, не исполняется в спринте).** Псевдо-порядок под транзакцией:
1. `snapshot = { sampleIds, storageRefs }` уже в `SessionFolderEviction` до удаления.
2. `deleteMany samples WHERE id ∈ snapshot.sampleIds AND collectionId = victim.collectionId AND sessionId IS NULL AND <серверный isPinnedByHuman>`. `count` сверяется с `snapshot.sampleIds.length`; расхождение → `decideAfterAttempt`, попытка отбрасывается, `ringSkipped += victim`, следующая жертва.
3. `updateMany` строку коллекции по id+`kind='system'∧systemKey` (условие «ещё в этой папке» уже выполнено через id папки сессии). Нет строк → `already_absent`.
4. `removeWithProof(storageRef)` только для путей без ссылок: `NOT EXISTS (SELECT 1 FROM samples WHERE storageRef = …)` — тот же предикат отказа, `already_absent` валиден.
5. Отказ снятия строк (шаг 2/3 падает/сверка не сошлась) → повтор `decideAfterAttempt`; исчерпано → `failCloseJob(phase='ring')` → пауза «закрытие не удалось», `status=waiting…` нет, выход `retry`.

**(5) Разрез на два PR (каждый ≤400 с тестами).**
- **PR-A (r1b-1):** чистая функция `planRing`, тип `RingPlan`, двойник `isPinnedByHuman` в SQL + зуб эквивалентности, запись `plan`/`ringSkipped` в `close`/`current`, расширение `GET current` счётчиками. Сухой ход полностью покрыт.
- **PR-B (r1b-2):** `evictVictim` (снимок → `deleteMany`+сверка → коллекция → файлы `removeWithProof` → `decideAfterAttempt`), `failCloseJob('ring')` → пауза; изолирован ключом `SESSION_PURGE_LIVE_ENABLED`, в спринте тестами вызывается через чистые порты. Красный вход — гонка «помечено после снимка».

**(6) Обязательные зубы с красным входом.**
- Пометка **после** снимка: `isPinnedByHuman` сработал в SQL-условии — жертва отменена, файл на месте, `ringSkipped++`.
- `count ≠ snapshot.length` → следующая жертва, `decideAfterAttempt`, состояние не разрушено.
- `need` только `inBuffer` (уже перенесённое не удваивается; вход с `inBuffer=false` и ненулевым размером → `need` без него).
- Порядок жертв: две жертвы с `closedAt` в разном порядке во входе → одинаковый `taken` (детерминизм).
- `no_space` при исчерпании жертв: `status` и пауза, `retry` доступен.
- `current` без утечки: JSON ответа не содержит ни одного id; grep по ответу — 0 совпадений с сэмпл-id.
- `SESSION_PURGE_LIVE_ENABLED=false`: `deleteMany`/`removeWithProof` не вызваны ни разу (spies), `plan` записан.

Уточнить: (а) в каком поле `RecordingSessionCloseJob` живёт `plan` — новое поле или блок внутри `outcomes`? (б) `current` считает `evicted` как `taken.length` или как число фактически снятых строк (в сухом ходе — 0)? Это меняет контракт двери.

---
