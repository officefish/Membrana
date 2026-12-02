/**
 * ORIGIN ПОЛИТИКИ СЕССИИ — чтение, запись и разноска (p1 #2736, вердикт M1). Порядок тот же, что у
 * политики буфера (#2308): сначала запись в кабинете, потом приборы. Кабинет — источник истины:
 * отказ сервера записей (в т.ч. `session_policy_invalid`) запись НЕ отменяет — наружу едет счёт
 * `{updated, failed}`, следующая запись или разноска довезёт. Каждая запись → разноска, без исключений.
 */
import { Injectable } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { MembraneContextFanoutService, type MembraneContextFanoutResult } from '../pair/membrane-context-fanout.service';
import { parseSessionPolicy, storedSessionPolicy, type SessionPolicy, type SessionPolicyDenyReason } from './session-policy';

type Written = { ok: true; sessionPolicy: SessionPolicy; contextSync: MembraneContextFanoutResult };
type Denied = { ok: false; reason: SessionPolicyDenyReason };

@Injectable()
export class MembraneSessionPolicyService {
  constructor(private readonly prisma: PrismaService, private readonly contextFanout: MembraneContextFanoutService) {}

  /** Общая политика мембраны; строку при чтении не заводит (нет строки — умолчания, привязка снята). */
  async readMembranePolicy(membraneId: string) {
    const row = await this.prisma.membraneSessionPolicy.findUnique({ where: { membraneId } });
    return { sessionPolicy: storedSessionPolicy(row), binding: row?.binding === true, isDefault: !row };
  }

  /** Общая политика + привязка одним телом (четыре поля и булево `binding`) → все приборы. */
  async setMembranePolicy(membraneId: string, raw: unknown): Promise<(Written & { binding: boolean }) | Denied> {
    const parsed = parseSessionPolicy(raw);
    if (!parsed.ok) return parsed;
    const binding = (raw as { binding?: unknown }).binding;
    if (typeof binding !== 'boolean') return { ok: false, reason: 'binding_invalid' };

    const data = { ...parsed.policy, binding };
    await this.prisma.membraneSessionPolicy.upsert({ where: { membraneId }, create: { membraneId, ...data }, update: data, select: { id: true } });
    const contextSync = await this.contextFanout.syncAllNodes(membraneId);
    return { ok: true, sessionPolicy: parsed.policy, binding, contextSync };
  }
}
