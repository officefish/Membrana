/**
 * Двери политики сессии (p1 #2736, вердикт M1). Отдельный контроллер по образцу
 * `membrane-downgrade-policy.controller.ts`; мембрана — из сессии, не из тела. Конвенция 12.08:
 * доменный отказ — `200 { ok:false, reason }`, 4xx — транспорту (401 сессия, 403/404 узел).
 */
import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { SessionGuard, type AuthenticatedRequest } from '../../common/guards/session.guard';

import { MembraneSessionPolicyService } from './membrane-session-policy.service';
import { MembraneService } from './membrane.service';

@ApiTags('Membranes')
@Controller('v1')
@UseGuards(SessionGuard)
export class MembraneSessionPolicyController {
  constructor(private readonly membraneService: MembraneService, private readonly policy: MembraneSessionPolicyService) {}

  @Get('membranes/me/session-policy')
  @ApiOperation({ summary: 'Membrane-level recording session policy with its binding; isDefault when never set' })
  async readMembrane(@Req() req: AuthenticatedRequest) {
    const membrane = await this.membraneService.getOrCreateMembraneForUser(req.authUser!.id);
    return this.policy.readMembranePolicy(membrane.id);
  }

  @Put('membranes/me/session-policy')
  @ApiOperation({ summary: 'Set { enabled, durationMinutes 30..600, selectionLimit 1..10000, criterion, binding }; fans out to all devices' })
  async setMembrane(@Req() req: AuthenticatedRequest, @Body() body: unknown) {
    const membrane = await this.membraneService.getOrCreateMembraneForUser(req.authUser!.id);
    return this.policy.setMembranePolicy(membrane.id, body);
  }
}
