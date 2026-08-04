import { getOrgLimitOverrides, getOrgUsageToday } from '@dataassistant/db';
import { config } from '../config.js';
import { appPool } from './sources.js';

export interface QuotaStatus {
  /** false when the org has hit a daily cap — the ask should be blocked. */
  ok: boolean;
  /** User-facing reason, present only when !ok. */
  message?: string;
  usage: { questions: number; costUsd: number };
  /** Effective limits (org override, else instance default). 0 = unlimited. */
  limits: { dailyQuestions: number; dailyCostUsd: number };
}

/**
 * Daily cost backstop for the ask path. The per-IP rate limit caps velocity; this
 * caps total volume/spend per org per day, so open signup can't run up the bill.
 * Effective limit = the org's DB override, or the instance default from config.
 */
export async function getQuotaStatus(orgId: string): Promise<QuotaStatus> {
  const [usage, overrides] = await Promise.all([
    getOrgUsageToday(appPool, orgId),
    getOrgLimitOverrides(appPool, orgId),
  ]);
  const dailyQuestions = overrides.dailyQuestions ?? config.quota.dailyQuestionsPerOrg;
  const dailyCostUsd = overrides.dailyCostUsd ?? config.quota.dailyCostUsdPerOrg;

  let message: string | undefined;
  if (dailyQuestions > 0 && usage.questions >= dailyQuestions) {
    message = `This workspace has reached its daily limit of ${dailyQuestions} questions. It resets at midnight UTC — an admin can raise the limit in Settings.`;
  } else if (dailyCostUsd > 0 && usage.costUsd >= dailyCostUsd) {
    message = `This workspace has reached its daily usage budget. It resets at midnight UTC — an admin can raise the limit in Settings.`;
  }

  return {
    ok: !message,
    ...(message ? { message } : {}),
    usage,
    limits: { dailyQuestions, dailyCostUsd },
  };
}
