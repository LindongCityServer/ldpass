/** ldbuild MCP 令牌与授权常量（与 ldbuild 网关的契约，不要在页面里另写一份）。 */
export const LDBUILD_TOKEN_PREFIX = 'ldp_mcp_v1_';
export const LDBUILD_TOKEN_TTL_DAYS = 90;
export const LDBUILD_MAX_ACTIVE_TOKENS = 3;
export const LDBUILD_SNAPSHOT_PATH = '/api/internal/ldbuild/snapshot';
export const LDBUILD_SNAPSHOT_SECRET_MIN_LENGTH = 32;
export const LDBUILD_SNAPSHOT_CLOCK_SKEW_SECONDS = 300;
export const LDBUILD_SNAPSHOT_NONCE_TTL_MS = 10 * 60 * 1000;

export const ldbuildTiers = ['reader', 'builder', 'operator', 'admin'] as const;
export const ldbuildGrantStatuses = ['active', 'suspended'] as const;

export type LdbuildTierValue = (typeof ldbuildTiers)[number];
export type LdbuildGrantStatusValue = (typeof ldbuildGrantStatuses)[number];

export const ldbuildTierLabels: Record<LdbuildTierValue, string> = {
  reader: '只读读者',
  builder: '建筑者',
  operator: '运维',
  admin: '管理员',
};

/** 运维开关：LDBUILD_MCP_ENABLED=0/false 时暂停签发新令牌与快照下发。 */
export function isLdbuildMcpEnabled(): boolean {
  const raw = process.env.LDBUILD_MCP_ENABLED?.trim().toLowerCase();
  return !(raw === '0' || raw === 'false' || raw === 'no' || raw === 'off');
}
