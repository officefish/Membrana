/**
 * РАЗНОСКА КОНТЕКСТА МЕМБРАНЫ ПО ЕЁ ПРИБОРАМ (#2281; политика переполнения — #2308).
 *
 * Зачем заведено. Квота живёт в кабинете, а СТЕРЕЖЁТ её media — по копии, лежащей у каждого
 * прибора. До сегодня эту копию обновляла ровно одна дорога: привязка (`PairService`). Значит
 * смена тарифа поднимала тариф в кабинете и НЕ трогала предел на приборе: пользователь видел
 * новый тариф и упирался в старую квоту до следующей привязки. Слово владельца 04.09: «квоту до
 * прибора доталкивает только привязка» — отсюда обязательство прогнать `syncMembraneContext` по
 * всем привязанным узлам после записи журнала.
 *
 * **Политика переполнения едет ТЕМ ЖЕ классом (#2308, M1).** Вердикт заседания: «разноска из
 * кабинета тем же классом, что квоты». Второго носителя разноски нет; поле `bufferPolicy` лежит
 * в том же контексте рядом с квотами. Отличие одно: квоты одинаковы для всех приборов мембраны,
 * а политика — PER-DEVICE при снятой галочке, поэтому контекст считается на каждый прибор.
 *
 * **Почему это отдельный носитель, а не строки внутри перехода.** У разноски своё поведение:
 * порядок «сначала журнал, потом приборы», частичный успех как ЗАКОННЫЙ исход и счёт
 * «N обновлено / M не удалось». Переход тарифа об этом знать не должен — он про то, законна ли
 * смена, а не про то, докуда доехала копия.
 *
 * **Порядок несущий: сначала журнал, потом приборы.** Обратный порядок означал бы, что приборы
 * знают тариф, которого мембрана не получила (транзакция могла упасть на гонке). Отказ media —
 * не повод откатывать смену: тариф сменён, журнал написан, обещание пользователю выполнено.
 * Незаехавшая копия чинится следующей привязкой или повтором, потерянная смена не чинится ничем.
 *
 * **Частичный успех — законный исход, а не ошибка.** Поэтому наружу едет СЧЁТ, а не булево:
 * «обновлено 3, не удалось 1» — это правда, которую пользователь и оператор могут прочитать;
 * `false` на всю операцию соврал бы про три доехавших прибора, `true` — про один недоехавший.
 */
import { Injectable, Logger } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { explainDevicePolicy, membranePolicyScope, type MembranePolicySetting } from '../membrane/buffer-policy';
import { warnIfSmartCleanupGated } from '../membrane/buffer-policy-gate-warn';
import { explainDeviceSessionPolicy, type DeviceSessionPolicyRow, type MembraneSessionPolicyRow } from '../membrane/session-policy';
import { MediaBridgeService, type MediaMembraneContext } from './media-bridge.service';

/** Счёт разноски. Наружу уезжает ровно это. */
export interface MembraneContextFanoutResult {
  /** Приборов, принявших новый контекст. */
  readonly updated: number;
  /** Приборов, до которых контекст не доехал. */
  readonly failed: number;
}

/** Строка мембраны в объёме, нужном для контекста: тариф + политика + привязка. */
interface MembraneForContext {
  readonly id: string;
  readonly tariff: {
    readonly tariffContractVersion: number;
    readonly userStorageQuotaBytes: bigint;
    readonly bufferQuotaBytes: bigint;
    readonly datasetCatalogId: string;
    readonly maxUserWorkspaces: number;
  };
  readonly bufferPolicy?: unknown;
  readonly bufferPolicyParams?: unknown;
  readonly bufferPolicyBinding?: boolean;
  // p1 #2736: строка `MembraneSessionPolicy` (`null` — её нет, привязка снята). `undefined` — звонящий её НЕ читал:
  // политика сессии в контекст не кладётся, сервер записей оставляет свою копию — не политика прибора в обход привязки.
  readonly sessionPolicy?: MembraneSessionPolicyRow | null;
}

const SESSION_POLICY_COLUMNS = {
  sessionPolicyEnabled: true,
  sessionPolicyDurationMinutes: true,
  sessionPolicySelectionLimit: true,
  sessionPolicyCriterion: true,
} as const satisfies Record<keyof DeviceSessionPolicyRow, true>;

/** Строка прибора в объёме, нужном для контекста: адрес в media + собственная политика. */
interface DeviceForContext extends DeviceSessionPolicyRow {
  readonly mediaDeviceId: string;
  readonly nodeId: string;
  readonly bufferPolicy?: unknown;
  readonly bufferPolicyParams?: unknown;
  /** ADR-0033 Р1: признак возобновления сценария — PER-DEVICE, у мембраны его нет. */
  readonly scenarioAutoResume?: unknown;
}

/**
 * Контекст прибора — ОДНА функция на все дороги (привязка, смена тарифа, смена политики,
 * смена галочки). Разойдись сборки полей по дорогам — media получала бы разный контекст по
 * разным путям, и «quota доехала, а политика нет» стало бы вопросом того, кто звонил.
 *
 * `device = null` — прибора ещё нет (первая привязка): при стоящей галочке он всё равно
 * слушает мембрану, при снятой — получает умолчание `stop`.
 */
export function membraneContextForDevice(
  membrane: MembraneForContext,
  device:
    | (Pick<DeviceForContext, 'bufferPolicy' | 'bufferPolicyParams'> &
        DeviceSessionPolicyRow &
        Partial<Pick<DeviceForContext, 'mediaDeviceId' | 'nodeId' | 'scenarioAutoResume'>>)
    | null,
): MediaMembraneContext {
  const explained = explainDevicePolicy({
    binding: membrane.bufferPolicyBinding === true,
    membrane,
    device,
  });
  // #2318 fail-closed: умная очистка в строке при выключенном гейте → в контекст едет stop, и
  // warn адресуется тому, чья строка подменена (мембрана при привязке, иначе прибор). Один раз на субъект.
  warnIfSmartCleanupGated(
    explained,
    explained.subject === 'membrane'
      ? { kind: 'membrane', id: membrane.id }
      : { kind: 'device', id: device?.mediaDeviceId ?? device?.nodeId ?? '—', membraneId: membrane.id },
  );
  return {
    membraneId: membrane.id,
    tariffContractVersion: membrane.tariff.tariffContractVersion,
    userStorageQuotaBytes: membrane.tariff.userStorageQuotaBytes.toString(),
    bufferQuotaBytes: membrane.tariff.bufferQuotaBytes.toString(),
    datasetCatalogId: membrane.tariff.datasetCatalogId,
    maxUserWorkspaces: membrane.tariff.maxUserWorkspaces,
    bufferPolicy: explained.policy,
    // ADR-0033 Р1: новый прибор (device = null) и всё, кроме явного true, — ВЫКЛ.
    scenarioAutoResume: device?.scenarioAutoResume === true,
    // p1 #2736: действующая политика сессии — ровно четыре поля, без `binding`; едет и при enabled=false.
    ...(membrane.sessionPolicy === undefined
      ? {}
      : { sessionPolicy: explainDeviceSessionPolicy({ membrane: membrane.sessionPolicy, device }).policy }),
  };
}

@Injectable()
export class MembraneContextFanoutService {
  private readonly logger = new Logger(MembraneContextFanoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mediaBridge: MediaBridgeService,
  ) {}

  /**
   * Прогнать текущий контекст мембраны по всем её приборам.
   *
   * Контекст читается ЗДЕСЬ и ЗАНОВО, а не принимается параметром: вызывающий только что сменил
   * тариф, и единственный источник правды о новых пределах — сама база после смены. Принять
   * контекст сверху значило бы разрешить звонящему разнести по приборам то, чего в базе нет.
   */
  async syncAllNodes(membraneId: string): Promise<MembraneContextFanoutResult> {
    return this.sync(membraneId, null);
  }

  /**
   * Разнести контекст на ОДИН прибор — при смене его собственной политики (#2308). Та же
   * функция контекста, тот же счёт: `{1, 0}` или `{0, 1}`.
   */
  async syncNode(membraneId: string, nodeId: string): Promise<MembraneContextFanoutResult> {
    return this.sync(membraneId, nodeId);
  }

  private async sync(membraneId: string, onlyNodeId: string | null): Promise<MembraneContextFanoutResult> {
    // Политика мембраны — отдельной строкой (`MembraneBufferPolicy`, см. schema); её отсутствие
    // законно и читается как stop со снятой привязкой.
    // Политика сессии мембраны (p1 #2736) — так же отдельной строкой; нет строки — привязка снята.
    const [membraneRow, setting, sessionPolicy] = await Promise.all([
      this.prisma.membrane.findUnique({ where: { id: membraneId }, include: { tariff: true } }),
      this.prisma.membraneBufferPolicy.findUnique({ where: { membraneId } }) as Promise<MembranePolicySetting | null>,
      this.prisma.membraneSessionPolicy.findUnique({ where: { membraneId } }),
    ]);
    const membrane = membraneRow ? { ...membraneRow, ...membranePolicyScope(setting), sessionPolicy } : null;
    if (!membrane) {
      // Мембраны нет — разносить нечего и некуда. Не ошибка разноски: субъект исчез.
      this.logger.warn(`разноска контекста пропущена — мембрана ${membraneId} не найдена`);
      return { updated: 0, failed: 0 };
    }

    // Приборы берём ВСЕ, включая отвязанные и отозванные: запись о приборе в media жива, и
    // предел она стережёт по своей копии. Пропустить их значило бы оставить в media заведомую
    // ложь о мембране ровно там, где она дороже всего — на неактивном, но существующем приборе.
    const devices: DeviceForContext[] = await this.prisma.device.findMany({
      where: {
        node: { membraneId: membrane.id },
        ...(onlyNodeId ? { nodeId: onlyNodeId } : {}),
      },
      select: { mediaDeviceId: true, nodeId: true, bufferPolicy: true, bufferPolicyParams: true, scenarioAutoResume: true, ...SESSION_POLICY_COLUMNS },
    });
    if (devices.length === 0) return { updated: 0, failed: 0 };

    const outcomes = await Promise.allSettled(
      devices.map((device) =>
        this.mediaBridge.syncMembraneContext(
          device.mediaDeviceId,
          membraneContextForDevice(membrane, device),
        ),
      ),
    );

    let updated = 0;
    let failed = 0;
    outcomes.forEach((outcome, index) => {
      if (outcome.status === 'fulfilled') {
        updated += 1;
        return;
      }
      failed += 1;
      // Логируем ПОШТУЧНО: счёт говорит «сколько», журнал — «какие именно». Без второго
      // оператор знает, что кто-то отстал, и не знает кто.
      const reason = outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason);
      this.logger.warn(
        `контекст мембраны ${membrane.id} не доехал до прибора узла ${devices[index]!.nodeId}: ${reason}`,
      );
    });

    return { updated, failed };
  }
}
