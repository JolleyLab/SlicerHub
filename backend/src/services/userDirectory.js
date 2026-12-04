/**
 * Finding people by name (people dialog), and who has turned that off.
 * notes/user-search-design.md
 *
 * "Allow others to find you by name" (user-preferences.findable_by_name) is on by default:
 * someone who never saved preferences has no row, so code asks who turned it off.
 *
 * Name search matches the start of a first or last name only; preferred names (honorifics,
 * names people choose to go by) are shown, never searched. Opted-out and inactive accounts
 * are removed before results are counted, so "too many matches" never hints that hidden
 * people exist.
 */

import { getPayloadClient } from '../payload/index.js';
import { findUsersByNamePart, getUserAccountState, getKeycloakUser, findUserByEmail } from './keycloakAdmin.js';
import { hasAppAccess } from '../auth/providers/keycloak.js';
import { avatarUrlFor } from './avatars.js';

export const NAME_SEARCH_MIN_LENGTH = 3;
export const NAME_SEARCH_MAX_RESULTS = 5;
/** How many Keycloak matches to look at; more than this is "too many". */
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

/** Every typed word starts one of the person's first- or last-name words. */
export function matchesNameStart(user, words) {
    const nameWords = splitWords(`${user.firstName} ${user.lastName}`);
    return words.every((w) => nameWords.some((n) => n.startsWith(w)));
}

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
 * People whose first or last name starts with what was typed.
 * `includeUnfindable`: platform admins also find people who turned name search off.
 * @returns {Promise<{ tooShort?: true, tooMany: boolean, users: { id, name, preferredName, avatarUrl }[] }>}
 */
export async function searchUsersByName(raw, { includeUnfindable = false } = {}) {
    const term = cleanNameTerm(raw);
    if (term.replace(/\s/g, '').length < NAME_SEARCH_MIN_LENGTH) return { tooShort: true, tooMany: false, users: [] };

    const words = splitWords(term);
    const longest = words.reduce((a, b) => (b.length > a.length ? b : a));
    const { users: candidates, truncated } = await findUsersByNamePart(longest, CANDIDATE_LIMIT);
    if (truncated) return { tooMany: true, users: [] };

    let matches = candidates.filter((u) => matchesNameStart(u, words));
    if (!includeUnfindable) {
        const hidden = await getUnfindableSubs(matches.map((u) => u.id));
        matches = matches.filter((u) => !hidden.has(u.id));
    }
    const active = await Promise.all(matches.map((u) => isActiveAppUser(u.id)));
    matches = matches.filter((_, i) => active[i]);
    if (matches.length > NAME_SEARCH_MAX_RESULTS) return { tooMany: true, users: [] };

    const users = await Promise.all(matches.map(async (u) => ({
        id: u.id,
        name: [u.firstName, u.lastName].filter(Boolean).join(' '),
        preferredName: u.preferredName || null,
        avatarUrl: await avatarUrlFor(u.id),
    })));
    users.sort((a, b) => a.name.localeCompare(b.name));
    return { tooMany: false, users };
}

/**
 * For display only (invite lists, member lists): the name a person goes by, i.e. their preferred
 * name if set, else first + last; '' when neither is set. Search never looks at preferred names
 * (matchesNameStart). Never falls back to the username, which in this realm is the email address.
 */
export function displayNameWithoutEmail(user) {
    return String(user?.preferredName || [user?.firstName, user?.lastName].filter(Boolean).join(' ')).trim();
}

/**
 * A person as shown to someone who isn't a platform admin: name and picture, without the email
 * or username (the username is the email here).
 */
export function withoutContactDetails(person) {
    const { email, username, ...rest } = person;
    return { ...rest, displayName: displayNameWithoutEmail(person) };
}

/**
 * The person being added to a case or group: by account id when they were found by name
 * search (only an active, approved account), otherwise by exact email (any account, as before).
 * Null when there's no such person.
 */
export async function findPersonToAdd({ userId, email }) {
    if (userId) {
        if (String(userId).length > 128) return null;
        const user = await getKeycloakUser(userId);
        return user && await isActiveAppUser(user.id) ? user : null;
    }
    return email ? findUserByEmail(String(email).trim()) : null;
}
