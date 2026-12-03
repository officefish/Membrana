import { ServerStorageBackend, type SampleRefusal } from '@membrana/media-library-service';
import { isBufferOverflowRefusal } from '@membrana/plugin-contracts';

import { subscribeQuotaRawBody } from '@/lib/buffer-policy-bridge';
import { subscribeMediaLibraryBufferCleared } from '@/lib/mediaLibraryHub';
import { useNodeConnectionStore } from '@/stores/nodeConnectionStore';

import { getDeviceOverflowHold } from './deviceOverflowHold';
import { resolveOverflowHoldOwner, startOverflowHoldOwnerBridge } from './ownerBridge';
import {
  createLocalStorageSessionCleanupSeqStore,
  createSessionCleanupReader,
  type SessionCleanupSeqStore,
} from './sessionCleanupSignal';
import type { DeviceOverflowHold, OverflowRefusalSnapshot } from './types';

let installedFor: DeviceOverflowHold | null = null;
let uninstall: (() => void) | null = null;

/** Привязка → метка владельца номера очистки; `null` — владелец неизвестен, читатель молчит. */
function currentCleanupSeqOwner(): string | null {
  const { hydrated, mode, pairing } = useNodeConnectionStore.getState();
  const owner = resolveOverflowHoldOwner(hydrated, mode, pairing);
  if (owner === null) return null;
  return owner.kind === 'autonomous' ? 'autonomous' : `${owner.membraneId}:${owner.deviceId}`;
}

/**
 * Сырой доменный отказ транспорта → снимок для носителя. Судит ИМПОРТИРОВАННЫЙ предикат словаря A
 * (`isBufferOverflowRefusal`, адаптер A-3 контракта интеграции): чужая причина (T15), дыра в
 * эпизоде или в осях → `null`, удержание «по серверу» не открывается — сервер обязан чеканить
 * эпизод целиком (M2). Своих строк словаря здесь нет.
 */
export function toOverflowRefusalSnapshot(refusal: SampleRefusal): OverflowRefusalSnapshot | null {
  if (!isBufferOverflowRefusal(refusal.raw)) return null;
  const body = refusal.raw;
  return {
    reason: body.reason,
    overflowId: body.overflowId,
    overflowAt: body.overflowAt,
    overflowPolicy: body.overflowPolicy,
    buffer: body.buffer,
    userStorage: body.userStorage,
  };
}

/**
 * Проводка носителя к пути отправки (M3 (б) главный источник + DoD 1):
 *  - доменный отказ сервера на POST пробы → `activateFromServer` (через словарь A);
 *  - шлюз отправки: при удержании `putSample` не делает fetch — 0 POST, 0 ретраев;
 *  - очистка буфера (`mediaLibrary.bufferCleared`) → `release('cleanup')`.
 *  - признак сервера «очистка сессии завершена» (`sessionCleanup` в сыром `/quota`, c1) →
 *    `release('cleanup')` по росту номера; тело приносит мост политики, своего запроса нет.
 *  - привязка прибора (мембрана + прибор) → `reconcileOwner` через мост владельца (#2463):
 *    эпизод чужой мембраны не показывается и запись не держит.
 * Идемпотентна: плагин, доска и мост состояния зовут её каждый — ставится один раз.
 */
export function installDeviceOverflowHoldWiring(
  hold: DeviceOverflowHold = getDeviceOverflowHold(),
  cleanupSeqStore: SessionCleanupSeqStore = createLocalStorageSessionCleanupSeqStore(),
): () => void {
  if (installedFor === hold && uninstall !== null) {
    return uninstall;
  }
  uninstall?.();

  ServerStorageBackend.setSampleUploadGate(() => hold.isHeld());
  const offRefusal = ServerStorageBackend.onSampleRefusal((refusal) => {
    const snapshot = toOverflowRefusalSnapshot(refusal);
    if (snapshot === null) return;
    hold.activateFromServer(snapshot);
  });
  const offCleared = subscribeMediaLibraryBufferCleared(() => {
    hold.release('cleanup');
  });
  const offSessionCleanup = subscribeQuotaRawBody(
    createSessionCleanupReader({ hold, store: cleanupSeqStore, owner: currentCleanupSeqOwner }),
  );
  const offOwner = startOverflowHoldOwnerBridge(hold);

  installedFor = hold;
  uninstall = () => {
    offRefusal();
    offCleared();
    offSessionCleanup();
    offOwner();
    ServerStorageBackend.setSampleUploadGate(null);
    installedFor = null;
    uninstall = null;
  };
  return uninstall;
}

/** Тесты: снять проводку и очистить реестр бэкенда. */
export function resetDeviceOverflowHoldWiringForTests(): void {
  uninstall?.();
  ServerStorageBackend.resetSampleRefusalWiringForTests();
}
