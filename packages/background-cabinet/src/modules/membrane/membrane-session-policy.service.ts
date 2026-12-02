/**
 * ORIGIN ПОЛИТИКИ СЕССИИ — чтение, запись и разноска (p1 #2736, вердикт M1). Порядок тот же, что у
 * политики буфера (#2308): сначала запись в кабинете, потом приборы. Кабинет — источник истины:
 * отказ сервера записей (в т.ч. `session_policy_invalid`) запись НЕ отменяет — наружу едет счёт
 * `{updated, failed}`, следующая запись или разноска довезёт. Каждая запись → разноска, без исключений.
 */
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { MembraneContextFanoutService, type MembraneContextFanoutResult } from '../pair/membrane-context-fanout.service';
import {
  deviceSessionPolicy,
  explainDeviceSessionPolicy,
  parseSessionPolicy,
  storedSessionPolicy,
  type SessionPolicy,
  type SessionPolicyDenyReason,
} from './session-policy';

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

  /** Своя политика прибора и действующая — с указанием, чья строка действует (`subject`). */
  async readNodePolicy(userId: string, nodeId: string) {
    const { node, policyRow } = await this.ownedNode(userId, nodeId);
    const effective = explainDeviceSessionPolicy({ membrane: policyRow, device: node.device });
    return { nodeId: node.id, sessionPolicy: deviceSessionPolicy(node.device), effectiveSessionPolicy: effective.policy, subject: effective.subject };
  }

  /** Своя политика прибора → этот прибор. При стоящей привязке — отказ `binding_active`, как у буфера. */
  async setNodePolicy(userId: string, nodeId: string, raw: unknown): Promise<(Written & { nodeId: string }) | Denied> {
    const { node, policyRow } = await this.ownedNode(userId, nodeId);
    const parsed = parseSessionPolicy(raw);
    if (!parsed.ok) return parsed;
    // Порядок отказов: форма → сопряжение → привязка. Без прибора нет строки, которую привязка защищает.
    if (!node.device) return { ok: false, reason: 'node_not_paired' };
    if (policyRow?.binding === true) return { ok: false, reason: 'binding_active' };

    const { enabled, durationMinutes, selectionLimit, criterion } = parsed.policy;
    await this.prisma.device.update({
      where: { nodeId: node.id },
      data: {
        sessionPolicyEnabled: enabled,
        sessionPolicyDurationMinutes: durationMinutes,
        sessionPolicySelectionLimit: selectionLimit,
        sessionPolicyCriterion: criterion,
      },
      select: { id: true },
    });
    const contextSync = await this.contextFanout.syncNode(node.membrane.id, node.id);
    return { ok: true, nodeId: node.id, sessionPolicy: parsed.policy, contextSync };
  }

  /** Те же проверки владения, что у политики буфера (нет узла — 404, чужой — 403), и строка мембраны. */
  private async ownedNode(userId: string, nodeId: string) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId }, include: { membrane: true, device: true } });
    if (!node) throw new NotFoundException('Node not found');
    if (node.membrane.userId !== userId) throw new ForbiddenException('Node access denied');
    const policyRow = await this.prisma.membraneSessionPolicy.findUnique({ where: { membraneId: node.membrane.id } });
    return { node, policyRow };
  }
}
