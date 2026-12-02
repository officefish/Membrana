import { describe, expect, it } from 'vitest';
import { parseEnv } from './env.schema';

const BASE = { API_INTERNAL_TOKEN: 'tok', ANTHROPIC_API_KEY: 'k', GITHUB_TOKEN: 't', GITHUB_OWNER: 'o', GITHUB_REPO: 'r' };

describe('RECORDING_SESSIONS_TICK_ENABLED (#2736, M3 П1)', () => {
  it('по умолчанию выключен; опечатка не включает тик', () => {
    expect(parseEnv(BASE).RECORDING_SESSIONS_TICK_ENABLED).toBe(false);
    for (const v of ['', 'yes', 'TRUE', 'false', '0']) {
      expect(parseEnv({ ...BASE, RECORDING_SESSIONS_TICK_ENABLED: v }).RECORDING_SESSIONS_TICK_ENABLED).toBe(false);
    }
  });

  it('включается только явным true/1', () => {
    for (const v of ['true', '1']) {
      expect(parseEnv({ ...BASE, RECORDING_SESSIONS_TICK_ENABLED: v }).RECORDING_SESSIONS_TICK_ENABLED).toBe(true);
    }
  });
});
