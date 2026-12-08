/**
 * Finding people by name (people dialog), and who has turned that off.
 * notes/user-search-design.md
 *
 * "Allow others to find you by name" (user-preferences.findable_by_name) is on by default:
 * someone who never saved preferences has no row, so code asks who turned it off.
 *
 * Name search matches the start of a first or last name only; preferred names (honorifics,
 * names people choose to go by) are shown, never searched. At most 5 results, best matches
 * first, with `hasMore` when others match too. There is no paging, so the search can't list
 * everyone. Opted-out and inactive accounts are removed before results are counted, so
 * `hasMore` never hints that hidden people exist.
 */

import { getPayloadClient } from '../payload/index.js';
import { findUsersByNamePart, findUsersByFirstAndLast, getUserAccountState, getKeycloakUser, findUserByEmail } from './keycloakAdmin.js';
import { hasAppAccess } from '../auth/providers/keycloak.js';
import { avatarUrlFor } from './avatars.js';
import { msg } from '../i18n/index.js';
import { displayNameWithoutEmail } from './personName.js';

export { displayNameWithoutEmail };

/** Letters in the longest typed word. Other words can be shorter ("ann wu"). */
export const NAME_SEARCH_MIN_LENGTH = 3;
export const NAME_SEARCH_MAX_RESULTS = 5;
/** How many Keycloak matches to look at per query. */
const CANDIDATE_LIMIT = 50;

/** Which of these people turned off "Allow others to find you by name". */
export async function getUnfindableSubs(kcSubs) {
    if (!kcSubs.length) return new Set();
    const result = await getPayloadClient().find({
        collection: 'user-preferences',
        where: {
            and: [
                { keycloak_sub: { in: kcSubs } },
                { findable_by_name: { equals: false } },
            ],
        },
        limit: kcSubs.length,
        depth: 0,
    });
    return new Set(result.docs.map(d => d.keycloak_sub));
}

/**
 * Letters (any script), spaces, apostrophes, periods and hyphens; everything else is dropped,
 * so wildcards and quotes never reach Keycloak.
 */
export function cleanNameTerm(raw) {
    return String(raw ?? '')
        .replace(/[^\p{L}\p{M}\s'.-]/gu, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
}

const splitWords = (text) => text.toLocaleLowerCase().split(/[\s-]+/).filter(Boolean);

const nameWordsOf = (user) => splitWords(`${user.firstName} ${user.lastName}`);
const letterCount = (word) => word.replace(/[^\p{L}]/gu, '').length;

/** Every typed word starts one of the person's first- or last-name words. */
export function matchesNameStart(user, words) {
    const nameWords = nameWordsOf(user);
    return words.every((w) => nameWords.some((n) => n.startsWith(w)));
}

/** Typed words that are a whole name word: "lee" ranks Anna Lee above Sam Leeson. */
function wholeWordMatches(user, words) {
    const nameWords = nameWordsOf(user);
    return words.filter((w) => nameWords.includes(w)).length;
}

const fullName = (u) => [u.firstName, u.lastName].filter(Boolean).join(' ');

/**
 * The part of an email after the @ (e.g. "queensu.ca"): enough to tell two people with the same
 * name apart by institution, without revealing the address.
 */
const emailDomain = (email) => String(email || '').split('@')[1]?.toLowerCase() || null;

/** Enabled, and approved to use the app (not a registration still awaiting review). */
async function isActiveAppUser(sub) {
    try {
        const state = await getUserAccountState(sub);
        return state.exists && state.enabled && hasAppAccess(state.realmRoles);
    } catch {
        return false;
    }
}

/**
 * People whose first or last name starts with what was typed, best matches first.
 * `includeUnfindable`: platform admins also find people who turned name search off.
 * @returns {Promise<{ tooShort?: true, hasMore: boolean, users: { id, name, preferredName, domain, avatarUrl }[] }>}
 */
export async function searchUsersByName(raw, { includeUnfindable = false } = {}) {
    const words = splitWords(cleanNameTerm(raw));
    const longest = words.reduce((a, b) => (letterCount(b) > letterCount(a) ? b : a), '');
    if (letterCount(longest) < NAME_SEARCH_MIN_LENGTH) return { tooShort: true, hasMore: false, users: [] };

    let { users: candidates, truncated } = await findUsersByNamePart(longest, CANDIDATE_LIMIT);
    if (truncated) {
        // Keycloak's 50 come in its own order, so the person wanted could be missing. Also ask
        // for whole-name matches ("Lee" among the Leesons) and, when more than one word was
        // typed, first and last name together ("christ wong" among all the Christophers).
        const pairs = words.slice(0, 3).flatMap((a, i, few) => few.filter((_, j) => j !== i).map((b) => [a, b]));
        const extra = await Promise.all([
            findUsersByNamePart(longest, CANDIDATE_LIMIT, { exact: true }).then((r) => r.users),
            ...pairs.map(([first, last]) => findUsersByFirstAndLast(first, last, CANDIDATE_LIMIT)),
        ]);
        candidates = [...new Map([...extra.flat(), ...candidates].map((u) => [u.id, u])).values()];
    }

    let matches = candidates.filter((u) => matchesNameStart(u, words));
    if (!includeUnfindable) {
        const hidden = await getUnfindableSubs(matches.map((u) => u.id));
        matches = matches.filter((u) => !hidden.has(u.id));
    }
    matches.sort((a, b) => wholeWordMatches(b, words) - wholeWordMatches(a, words)
        || fullName(a).localeCompare(fullName(b)));

    // Check accounts in rank order, only until one more than can be shown is found.
    const shown = [];
    let next = 0;
    while (shown.length <= NAME_SEARCH_MAX_RESULTS && next < matches.length) {
        const batch = matches.slice(next, next + NAME_SEARCH_MAX_RESULTS + 1 - shown.length);
        next += batch.length;
        const active = await Promise.all(batch.map((u) => isActiveAppUser(u.id)));
        shown.push(...batch.filter((_, i) => active[i]));
    }

    const users = await Promise.all(shown.slice(0, NAME_SEARCH_MAX_RESULTS).map(async (u) => ({
        id: u.id,
        name: fullName(u),
        preferredName: u.preferredName || null,
        domain: emailDomain(u.email),
        avatarUrl: await avatarUrlFor(u.id),
    })));
    // More than can be shown; or the list is full and Keycloak had more it didn't send.
    const hasMore = shown.length > NAME_SEARCH_MAX_RESULTS || (truncated && shown.length >= NAME_SEARCH_MAX_RESULTS);
    return { hasMore, users };
}


/**
 * A person as shown to someone who isn't a platform admin: name and picture, without the email
 * or username (the username is the email here). Someone with no name yet (usually an invitee
 * who hasn't set up their account) is an "Unnamed member".
 */
export function withoutContactDetails(person) {
    const { email, username, ...rest } = person;
    return { ...rest, displayName: displayNameWithoutEmail(person) || msg('user_lookup.unnamed_member') };
}

/** App admins and org admins: they find everyone and see everyone's email. */
export function isPlatformAdmin(req) {
    return req.user?.role === 'admin' || req.user?.role === 'org-admin';
}

/**
 * Emails stay with platform admins (and each person's own): everyone else sees names and
 * pictures. People can be added by name search, so others on a case or in a group may not know
 * (or need) their email. `accountIdOf` picks the person's account id out of the object.
 */
export function contactDetailsFor(req, accountIdOf = (person) => person.id) {
    const seesAll = isPlatformAdmin(req);
    return (person) => (!person || seesAll || accountIdOf(person) === req.user?.keycloakSub
        ? person
        : withoutContactDetails(person));
}

/**
 * The person being added to a case or group: by account id when they were found by name
 * search, otherwise by exact email (any account, as before). Null when there's no such person.
 * By id, only someone name search could have returned: an active, approved account, and (unless
 * `includeUnfindable`, for platform admins) not someone who turned off "find me by name", whose
 * id may be known from a shared case.
 */
export async function findPersonToAdd({ userId, email }, { includeUnfindable = false } = {}) {
    if (userId) {
        if (String(userId).length > 128) return null;
        const user = await getKeycloakUser(userId);
        if (!user || !(await isActiveAppUser(user.id))) return null;
        if (!includeUnfindable && (await getUnfindableSubs([user.id])).has(user.id)) return null;
        return user;
    }
    return email ? findUserByEmail(String(email).trim()) : null;
}
