# 04. Карта по коду: от двух звеньев к трём (полигон)

Дерево: `Membrana-tooling`, `git log -1 --oneline` → `cf187690 chore(ritual): хвост вечера 2026-11-21 … (#2732)`. Только чтение. Порядок: `yarn tooling:overview`, затем поиск по дереву (граф codebase-memory для этого дерева не проиндексирован — использован греп). Каждая ссылка `путь:строка` прочитана. «Новое» = в коде отсутствует.

Сокращения путей: `cab/` = `packages/background-cabinet/`, `med/` = `packages/background-media/`, `off/` = `packages/background-office/`, `cli/` = `apps/client/src/`.

## A. Восемь шагов

| # | Шаг | Уже есть | Переиспользуется | Новое | Размер | Зависит | Неизвестно |
|---|---|---|---|---|---|---|---|
| 1 | Сессии записи | Только проект (`docs/meeting/device-recording-sessions/EPIC_RECORDING_SESSIONS.md`). В схемах нет `MembraneSessionPolicy`, `sessionEnabledAt`, `SESSION_PURGE_LIVE_ENABLED` (греп по `packages apps scripts` — пусто; `RecorderRecordingSession` в `packages/device-board/src/runtime/recorder-recording-session.ts:8` — другое, окно rolling-записи) | Рассылка контекста (`cab/src/modules/pair/membrane-context-fanout.service.ts:78`), образец таблиц политики мембраны (`cab/prisma/schema.prisma:101`), `/quota` как носитель признаков (`med/src/modules/devices/devices.service.ts:300-302`), перенос из буфера (`med/src/modules/samples/samples.service.ts:428`) | Таблицы политики и машины, тик, фазы закрытия, кольцо, читатель на приборе | L — две схемы, office, клиент, боевое удаление под ключом | — | Проект кладёт тик в office (один адрес media, см. B-11): для локального сервера тик надо либо вести на самом сервере, либо office должен знать список серверов. Граница кольца = «байты квоты библиотеки» — на локальном сервере это предел владельца (раздел C) |
| 2 | Локальный сервер | Экземпляр переносим: свой Postgres, том блобов, свой ключ (`med/docker-compose.yml:18-19,38,53`; `med/src/config/env.schema.ts:28-30`). Прибор берёт адрес и ключ из ответа привязки (`cab/src/modules/pair/pair.service.ts:115-116`; `cli/lib/resolveMediaLibraryBackend.ts:60-63`) | Весь `background-media` как есть; клиентский ключ прибора (`med/prisma/schema.prisma:104-118`) | Сущность сервера в кабинете, маршрутизация моста по серверу, хранение ключа каждого сервера, экран в кабинете, предел владельца | L — 15 мест «сервер один» (раздел B), привязка — боевая дорога | развилка G | Достижим ли локальный сервер из центра по входящему адресу; ходит ли прибор в кабинет напрямую (привязка, журнал, WebSocket идут в кабинет: `cli/api/pairing.ts:79`, `cli/api/journal.ts:58`, `cab/src/modules/node-realtime/node-realtime.gateway.ts:37`) |
| 3 | Перенос в центральную библиотеку | Дверь приёма с проверкой квоты (`med/src/modules/samples/samples.controller.ts:71`, `samples.service.ts:221-231`), чтение блоба (`samples.controller.ts:123`), перенос внутри прибора (`:175`, `:197`), копирование каталога в библиотеку (`med/src/modules/collections/catalog-provision.service.ts:165`), источник `move`/`catalog` (`med/prisma/schema.prisma:29-35`) | Приём и отказ по квоте — без изменений | Межсерверная дорога (кто кого зовёт, чьим ключом), очередь и повтор, защита от дублей, пометка происхождения | M — приёмник готов, новое только транспорт между серверами | 2 | У прибора сегодня ОДНА запись в media (`cab/prisma/schema.prisma:172`, `@unique`). Чтобы отобранное легло в центр, прибору нужна вторая запись в центральном media либо библиотека центра должна принадлежать мембране. Предел загрузки файла — `MAX_UPLOAD_BYTES` (`med/src/config/env.schema.ts:43`) |
| 4 | Обнаружение как событие | Оценка рождается на приборе (раздел D); краткий итог уходит по WebSocket в кабинет и НЕ сохраняется (`cab/src/modules/node-realtime/node-realtime-journal.handler.ts:119-121`); отчёты журнала сохраняются в кабинете (`:130-140`, `cab/prisma/schema.prisma:227`) | Форма `AnalysisBriefPayload` (`cab/src/domain/node-realtime-wire.ts:268-275`), приём с защитой от дублей (`schema.prisma:243`), чтение `combinedScore` (`cli/plugins/mic-combined-detection/micCombinedDetectionPlugin.ts:87-98`) | Сущность события на сервере записей (в media таблицы событий нет — `med/prisma/schema.prisma:59-418` просмотрена по списку моделей), дверь приёма, очередь на приборе при обрыве, показ | M — источник и форма есть, нет хранилища и двери | — (на локальный сервер — после 2) | Куда событие: в сервер записей (локальный) или в кабинет, как журнал сегодня. Частота (каждое окно или смена состояния) |
| 5 | Эталон: координаты и погода | Спутник записи `capture-sidecar/1` с заявленными полями `distanceM, heightM, place, weather, wind` (`scripts/lib/capture-sidecar.mjs:5-8`), заполняется руками (`scripts/field-capture.mjs:100-101,280`). Серверное время записи (`med/prisma/schema.prisma:173`) | Спутник как образец; `Sample.notes` (`:172`) — единственное свободное поле | Импорт журнала координат, модель трека и погоды, привязка по времени к записям и событиям | M — формат и хранение новые, привязка по времени простая | 4 (для событий) | Формат журнала эталонного аппарата — не найден (греп `latitude\|longitude\|gps\|geojson` по `packages apps scripts` — только спутник и тарифная сетка) |
| 6 | Модель и её доставка | Нейросеть вшита в сборку (`cli/plugins/neural-drone-analyzer/yamnetBrowserModel.ts:11`), грузится `tf.loadGraphModel` (`packages/services/detectors/yamnet/src/core/model.ts:42`); пороги — генерируемая константа (`packages/services/drone-detection-orchestrator/src/calibration-preset.ts:6-12`); метки проб `drone/not_drone/unlabeled` (`med/prisma/schema.prisma:23-27`); подбор порогов (`scripts/calibrate-detectors.mjs:2-3`) | Метки и размеченная библиотека; каналы «сервер → прибор» (раздел F) | Обучение (кода обучения нет: греп `train\|fit\|torch\|keras` — только подбор порогов), реестр версий, доставка весов, откат | L — нет ни обучения, ни канала доставки | 5 (качество), 3 (данные в центре) | Где обучать; допустимый размер весов; кто решает о смене версии |
| 7 | Четыре канала, пеленг, часы | Захват — один канал (раздел E). Контракты `SyncedTimestamp`, `TimeSyncProvider`, `TdoaResult` заморожены (`packages/core/src/contracts/acoustic-network.ts:3,12,22,30`); пакет `packages/services/tdoa` — заглушка (`package.json`: версия `0.0.0-frozen`). Право тарифа `bearing.position` (`docs/tariffs/tariff-grid.json:76-79`) | Замороженные контракты; право в сетке | Многоканальный захват, формат 4-канальной записи, оценка пеленга, сверка часов | L — моно зашито в запись, DTO сервера и анализ | 2 (часы — с локальным сервером) | Даёт ли `getUserMedia` в Electron 4 сырых канала с выбранного входа — не проверено; геометрия решётки |
| 8 | Слияние на локальном сервере | Ничего: ни позиции, ни трека, ни карты (греп `leaflet\|maplibre\|mapbox\|multilaterat` — пусто) | События шага 4, часы шага 7 | Сервис слияния, модель позиции/трека, живая карта | L | 2, 4, 7 | Координаты самих приборов нигде не хранятся (`cab/prisma/schema.prisma:154-191`, `med/prisma/schema.prisma:59-99` — полей нет) |

## B. Где код считает, что сервер записей один

| # | Место | Ссылка |
|---|---|---|
| 1 | Кабинет: один служебный адрес `MEDIA_API_URL` | `cab/src/config/env.schema.ts:31` |
| 2 | Кабинет: один публичный адрес `MEDIA_PUBLIC_API_URL` | `:33`, `:53` |
| 3 | Кабинет: один служебный ключ `MEDIA_API_TOKEN` (по умолчанию `API_INTERNAL_TOKEN`) | `:35`, `:52` |
| 4 | Мост кабинета: одна база и один ключ на все 14 методов, единственный выход наружу | `cab/src/modules/pair/media-bridge.service.ts:124,130,224,250` |
| 5 | Привязка: регистрирует прибор в единственном media и отдаёт прибору глобальный адрес | `cab/src/modules/pair/pair.service.ts:67,116` |
| 6 | `GET /v1/media/session` для браузера: глобальный адрес | `cab/src/modules/sample-library/sample-library.service.ts:159`; `sample-library.controller.ts:34` |
| 7 | Рассылка контекста: все приборы мембраны через один мост | `cab/src/modules/pair/membrane-context-fanout.service.ts:167` |
| 8 | Прокси библиотеки для браузера: по `deviceId`, сервер не выбирается | `cab/src/modules/media-proxy/media-proxy.service.ts:79` → мост `:256` |
| 9 | Порт заказа прогонов журнала: тот же адрес и ключ | `cab/src/modules/journal/journal.module.ts:47-48` |
| 10 | Модель кабинета: у прибора есть `mediaDeviceId`, ссылки на сервер нет | `cab/prisma/schema.prisma:172` |
| 11 | Office: одна пара `MEDIA_API_URL` / `MEDIA_API_TOKEN`; ею ходят уборка холодного архива и снимок | `off/src/config/env.schema.ts:19,21`; `off/src/modules/cold-archive-sweep/cold-archive-sweep.client.ts:97-102`; `off/src/linear-snapshot/media-snapshot.client.ts:34,40` |
| 12 | Прибор: боевой адрес по умолчанию и переменная сборки `VITE_MEDIA_API_URL`, которая ПЕРЕБИВАЕТ адрес из привязки | `cli/api/pairing.ts:4,17-20` |
| 13 | Сборка: адрес вшит в образ кабинета; dev-прокси на один адрес | `.github/workflows/cabinet-images.yml:36`; `apps/cabinet/vite.config.ts:10`; `apps/client/vite.config.ts:24` |
| 14 | Выкатка: 14 сценариев `scripts/_ssh-media-*.mjs` на один хост и фиксированные пути; одна процедура `deploy-media-vps`; выкатка кабинета прописывает фиксированный адрес | `scripts/_ssh-media-deploy.mjs:35,89`; `scripts/_ssh-media-smoke.mjs:15-16`; `scripts/deploy-run.mjs:33`; `scripts/_ssh-cabinet-mp3-post-deploy.mjs:34-36` |
| 15 | Служебные сценарии с адресом по умолчанию | `scripts/lib/media-token.mjs:14`; `scripts/drift-anchor-data.mjs:41`; `scripts/_deploy-preflight.mjs:126-139`; `scripts/tariff-devices-fanout.mjs:9-10` |

**Итого 15 мест:** кабинет 10, office 1, прибор 1, сборка 1, сценарии 2. Вызовов моста — 15 в 7 файлах (`pair.service.ts:67,70,81,83,84`; `membrane-context-fanout.service.ts:167`; `sample-library.service.ts:78,121,180`; `membrane.service.ts:265,368`; `media-downgrade-archive.port.ts:104,129`; `media-proxy.service.ts:79`; `journal/selection/media-run.port.ts:90`) — все принимают только `deviceId`.

Что уже НЕ мешает: прибор хранит адрес и ключ из привязки, а не из сборки (`cli/api/pairingCredentials.ts:11-12`); ключ экземпляра свой (`med/src/common/guards/media-device-access.guard.ts:31`); media в рантайме в кабинет не ходит (`med/src/modules/library-ownership/ownership-axis.ts:4-7`). Для нового экземпляра надо задать `CLIENT_CORS_ORIGINS` (`med/src/config/env.schema.ts:52-54`).

## C. Откуда пределы хранения

Цепочка: сетка `docs/tariffs/tariff-grid.json` (права `storage.hot`, `storage.buffer`, `nodes.max`; верхний тариф `observatory-v1`: 4 ГБ / 4 ГБ / 9 узлов, строка `:209`) → проекция в `Tariff` (`cab/src/domain/tariff-grid-base.ts:64-67`; `cab/prisma/schema.prisma:54,56,63`) → контекст прибора (`membrane-context-fanout.service.ts:101-102`) → `POST /v1/devices` при привязке и `PATCH /v1/devices/:id/membrane` при смене (`med/src/modules/devices/devices.controller.ts:64,114`) → копия в строке `Device` media (`devices.service.ts:147-148,215-216`; `med/prisma/schema.prisma:66-67`) → `getQuota` считает занятое ПО ПРИБОРУ (`devices.service.ts:254-277`) и отдаёт пределы (`:283,288`) → загрузка отказывает по оси (`samples.service.ts:223-224`).

Факты: предел копируется каждому прибору, то есть объём тарифа действует на прибор, не на мембрану и не на сервер (`devices.service.ts:254-256`). Запасной предел из окружения есть только для строк без копии (`med/src/modules/devices/device-limits.ts:35-42`; `env.schema.ts:33-38,84-87`). Общего бюджета сервера нет.

Для сервера с пределом владельца менять: (1) рассылка сегодня ВСЕГДА шлёт байты тарифа (`fanout:101-102`), а поля обязательны (`med/src/modules/devices/devices.dto.ts:38,41`) — нужен режим «пределы не от тарифа»; (2) бюджет сервера целиком (диск) — новое, сегодня только поприборные оси; (3) понижение тарифа считает по буферу тарифа (`cab/src/modules/tariff/tariff-downgrade.service.ts:156`) и уборка архива из office (B-11) — к локальному серверу применяться не должны; (4) кольцо сессий (шаг 1) упирается в ту же ось `userStorage`.

## D. Обнаружение сегодня

- **Где рождается оценка:** окно звука → детекторы → `combinedScore` (`cli/plugins/mic-combined-detection/micCombinedDetectionPlugin.ts:68-98`); детекторы DSP с порогами (`createCombinedStreamDetectors.ts:78-90`) и нейросеть; потребитель — тревога на приборе (`cli/plugins/mic-proximity-alarm/micProximityAlarmPlugin.ts:75`). Время окна — часы прибора (`micCombinedDetectionPlugin.ts:76`).
- **Что покидает прибор:** (а) краткий итог `analysis.brief` (`isDetected`, `confidence`) по WebSocket — кабинет только пересылает браузерам, не хранит (`cli/lib/micLiveRealtimeBridge.ts:39-47`; `node-realtime-journal.handler.ts:119-121`); (б) отчёты и живые записи журнала — в базу КАБИНЕТА по WebSocket (`:130-163`) и REST (`cli/api/journal.ts:58,74`); (в) звук — в media. `combinedScore` как таковой никуда не уходит. В сервер записей результаты обнаружения не попадают.
- **Каналы прибор → сервер:** REST в media ключом прибора; REST и WebSocket `/v1/nodes/realtime` в кабинет (`node-realtime.gateway.ts:37`); у фонового полевого узла — опрос очереди (`med/src/modules/firebat-node/firebat-node.controller.ts:105,116,157`; `scripts/firebat-poller.mjs:35`).
- **Каналы сервер → прибор:** опрос `/quota` раз в 60 с (`cli/hooks/usePairStatusMonitor.ts:9,45`); WebSocket кабинета: команды, захват, права тарифа (`node-realtime-wire.ts:441,455,465`); очередь заданий media — в памяти процесса, виды `capture`, `diagnostics` (`med/src/modules/firebat-node/task-queue.service.ts:4,24,79`). Сервер записей сам к прибору не обращается.

## E. Захват звука и часы

- Поток берётся `getUserMedia({audio: …})` с выбором входа, без указания числа каналов (`packages/services/audio-engine/src/core/microphone.ts:20`; `cli/modules/microphone/MicrophoneModule.tsx:142-145`).
- Запись — жёстко один канал, 48 кГц: `channelCount: 1`, берётся `inputs[0][0]`, результат `channels: 1` (`cli/plugins/mic-buffer-recorder/clipRecorder.ts:26,58,96`; `types.ts:16`).
- Живой анализ — через один `AnalyserNode` (`packages/services/audio-engine/src/core/live-sampler.ts:152,225`).
- Сервер принимает только 1 или 2 канала (`med/src/modules/samples/samples.dto.ts:84,116`), хотя колонка — `Int` (`med/prisma/schema.prisma:167`).
- Часы: время записи — серверное `createdAt` (`med/prisma/schema.prisma:173`; так же решено в эпике, M2). Время отчётов журнала — от прибора, серверное лишь запасное (`node-realtime-journal.handler.ts:131,156`). Сверки часов нет: греп `clockOffset|clockSkew|serverTime|ntp` — пусто; контракты заморожены (`acoustic-network.ts:3`).

## F. Упаковка и доставка детекторов

- Плагины прибора вкомпилированы в сборку и регистрируются кодом (`cli/modules/registerClientModules.ts:177-184`). Манифест с `version` есть у серверных плагинов (`packages/plugin-contracts/src/manifest.ts:32-42`), дома крепления — только кабинет и media (`homes.ts:24-27`), не прибор.
- Веса нейросети — файлы пакета, попадают в сборку (`yamnetBrowserModel.ts:11`).
- Студия — установщик без канала обновления: `--publish never`, `"publish": null` (`apps/membrana-studio/package.json:16,31`). Новая модель сегодня = новая сборка и ручная установка.
- Что уже доезжает с сервера на прибор как данные: шаблоны трендов (`med/src/modules/trends-templates/trends-templates.controller.ts:17,25,33`; `med/prisma/schema.prisma:180-190`), сценарий и рабочие области (`device-scenarios.controller.ts:17`, `device-workspaces.controller.ts:34`), права тарифа (`cab/src/modules/node-realtime/node-realtime.service.ts:161-177`), признаки в `/quota`.
- `kits/` — наборы инструментов агентов (`angelina-bridge`, `tasks-master` …), к прибору отношения не имеют. Реестра версий моделей — не найдено.

## G. Развилка: локальный сервер — узел, сущность или свойство мембраны

Общие факты: у пользователя ровно одна мембрана (`cab/prisma/schema.prisma:72`, `@unique`); узел кабинета тянет ключи доступа, прибор, захват, аренду сценария (`:159-162`) и считается в лимит `nodes.max` (`cab/src/modules/membrane/membrane.service.ts:208-209`); привязка узла сама создаёт прибор В media (`pair.service.ts:67`); колонки на `Membrane` добавлять нельзя — ломается перегрузка `requireOwnedMembrane`, настройки мембраны живут отдельными таблицами (`schema.prisma:90-93,101,125,145`); на `Device` колонки добавлялись (`:183-187`).

| | За | Против | Миграция | Что ломается |
|---|---|---|---|---|
| **A. Узел другого рода** | Готовы ключи доступа, отзыв, живость (`node-liveness.controller.ts:12,18`), экран узлов (`apps/cabinet/src/pages/NodesPage.tsx:70`). В media есть `DeviceKind` (`med/prisma/schema.prisma:11-15`) | Узел = прибор с записью в media (`schema.prisma:170-172`), а сервер сам media: привязка зовёт `registerDevice` — регистрировать сервер негде. Занимает место в `nodes.max` (1/4/9). Узлу положены политика буфера, автозапуск сценария, захват — серверу бессмысленны. Места, берущие «первый узел»/«все узлы»: `pair.service.ts:134,139`, `sample-library.service.ts:150-156` | Колонка рода на `Node` + фильтр во всех выборках узлов | Счёт узлов тарифа, статус привязки, список приборов в `media/session` |
| **B. Отдельная сущность** | Сервер — другой предмет: адрес, служебный ключ, предел, а не микрофон. Прибор ссылается на свой сервер одной колонкой; пусто = центральный, поведение прежнее. Допускает несколько серверов и приборы, работающие с центром напрямую | Мост надо научить выбирать сервер по прибору (15 вызовов). Служебный ключ сервера придётся хранить в базе кабинета в извлекаемом виде (сегодня ключи media только в окружении) | 1 таблица + 1 необязательная колонка на `Device`, без дозаполнения | При пустой ссылке — ничего; риск в боевой дороге привязки |
| **C. Свойство мембраны** | Точно по образцу трёх таблиц настроек мембраны; не нужна колонка на приборе; совпадает со словом «полигон = мембрана» | Мембрана у пользователя одна → один сервер на учётную запись, все приборы уходят на него; смешать «часть приборов в центр» нельзя. Центральная библиотека шага 3 требует записи прибора в центре — при «у мембраны один сервер» ей негде жить | 1 таблица с `@@unique([membraneId])` | Центральная библиотека мембраны с локальным сервером; второй полигон в той же учётной записи |

**Рекомендация (решает владелец): B с привязкой к мембране** — таблица серверов записей, каждая строка принадлежит мембране; у прибора необязательная ссылка на сервер, пустая = центральный. Причины: (1) A противоречит устройству привязки и съедает узлы тарифа; (2) C при одной мембране на пользователя запирает один сервер на учётную запись и оставляет без места центральную библиотеку; (3) B при пустой ссылке не меняет ни одной живой дороги и берёт от C владение через мембрану. **Главный риск:** хранение служебных ключей локальных серверов в базе кабинета и переделка единственного выхода моста, через который идёт привязка; плюс недоказанная достижимость локального сервера из центра (рассылка контекста — это вызов ИЗ кабинета, `fanout:167`).

## H. Порядок и что можно начать сейчас

Можно начинать на одном приборе и центральном сервере:
- **1** — уже спроектирован; учесть оговорку про тик office (A-1).
- **4** — событие обнаружения в существующий media: источник и форма готовы.
- **5** — импорт эталона и привязка по `createdAt`.
- **7, часть** — проверка 4-канального захвата на приборе и формат записи (без пеленга по сети).
- **6, часть** — обучение на размеченной библиотеке вне прибора.

Ждут решения развилки: **2**, за ним **3**. Ждут 2 + 4 + 7: **8**.

Предлагаемый порядок: 1 → 4 → решение G → 2 → 3 → 5 (параллельно с 2) → 7 → 6 (доставка) → 8.

## Не найдено

- Формат журнала координат эталонного аппарата и источник погоды (греп `latitude|longitude|gps|geojson|weather`; найден только ручной спутник записи).
- Код обучения модели и реестр версий моделей (греп `train|fit|torch|keras|sklearn`).
- Канал обновления Студии или весов (греп `autoUpdater|electron-updater`).
- Сверка часов, пеленг, карта, координаты приборов (грепы выше).
- Код эпика сессий — в дереве только документы.
- Проверка, отдаёт ли Electron четыре сырых канала, — в коде не отражена, нужен опыт на приборе.

---

## Решения владельца (30.11.2026) — поверх карты

1. **Развилка закрыта: локальный сервер — отдельная сущность** в кабинете (вариант B карты), создаётся наряду с узлами.
2. **Конечный прибор на центральный сервер не ходит.** Всё, что сегодня идёт с прибора прямо в кабинет (привязка, журнал, живой канал), на полигоне идёт через локальный сервер.
3. **Из центра с прибором можно работать напрямую** — слушать звуки, запускать сценарии. Значит, локальный сервер — не только сервер записей, но и **шлюз**: принимает от кабинета команды и запросы и доводит их до своих приборов.

Следствие для шага 2: он шире, чем «второй экземпляр сервера записей». В него входят привязка прибора к локальному серверу, передача команд и живого звука через шлюз, журнал прибора, работа при обрыве связи с центром.

## Поправки к карте (найдены при написании проекта 05, 30.11.2026)

1. Раздел B: не все вызовы моста принимают `deviceId` — `registerDevice(name, membrane)` идентификатора прибора не принимает (`packages/background-cabinet/src/modules/pair/media-bridge.service.ts:265-268`, вызов `pair.service.ts:67`). Единственное место, где сервер выбирается без прибора.
2. Раздел D: монитор раз в 60 с сначала опрашивает кабинет — `GET /v1/pair/status` (`apps/client/src/hooks/usePairStatusMonitor.ts:26`, `apps/client/src/api/pairing.ts:91`), потом media; строка 45 — комментарий.
3. Прямых обращений прибора в кабинет не три, а шесть: привязка, журнал (запись и чтение — `apps/client/src/api/journal.ts:109,120,155,176`), WebSocket, опрос статуса привязки, `GET /health` (`pairing.ts:105`), ссылка на интерфейс кабинета (`apps/client/src/lib/overflow-window/cabinetMembraneUrl.ts:13`).
4. Привязка выдаёт прибору сессию пользователя кабинета (`pair.service.ts:99-109`), ею прибор входит в WebSocket (`node-realtime-auth.service.ts:13-25`). Ещё одно место «первого узла» — `node-realtime-auth.service.ts:48`; «представительный прибор» каталога — `sample-library.service.ts:185`.
5. Раздел B-12: `VITE_MEDIA_API_URL` в сборке Студии не задаётся — только `apps/client/.env.development:3` и образ кабинета (`.github/workflows/cabinet-images.yml:36`).
