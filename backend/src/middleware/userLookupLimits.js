/**
 * Rate limits for finding people (notes/user-search-design.md, "Rate limits"). Shared by
 * every route that looks someone up, so each person has one budget across cases and groups.
 *
 * Exact email lookup says whether an account exists, so it's held tighter than name search,
 * which runs as people type.
 */

import { perUserRateLimits } from './rateLimit.js';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

export const emailLookupLimits = perUserRateLimits('user-lookup-email',
    [{ windowMs: MINUTE, max: 10 }, { windowMs: HOUR, max: 50 }], 'rate_limit.user_lookup');

export const nameSearchLimits = perUserRateLimits('user-lookup-name',
    [{ windowMs: MINUTE, max: 30 }, { windowMs: HOUR, max: 200 }], 'rate_limit.user_lookup');
