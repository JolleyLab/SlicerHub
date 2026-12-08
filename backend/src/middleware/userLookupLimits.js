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

/** Applies `limiters` only to requests whose body has an email (not an account id). */
const onlyByEmail = (limiters) => limiters.map((limit) => (req, res, next) => (req.body?.email ? limit(req, res, next) : next()));

/**
 * Adding someone by email (case invites, group members): the reply also says whether an account
 * exists, so it's held to the same numbers as email lookup. A separate budget, so finding someone
 * by email and then adding them counts once in each; adds by account id (found by name) don't count.
 */
export const addByEmailLimits = onlyByEmail(perUserRateLimits('user-add-email',
    [{ windowMs: MINUTE, max: 10 }, { windowMs: HOUR, max: 50 }], 'rate_limit.user_add'));
