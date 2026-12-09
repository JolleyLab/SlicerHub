import { t } from '../i18n/index.js';

/**
 * Display names for a list of people, numbering those the server sent without a name
 * ("Unknown user 1", "Unknown user 2"…) so several can be told apart, as the people dialog does.
 */
export function memberNames(members, nameOf = (m) => m.displayName) {
    let n = 0;
    return (Array.isArray(members) ? members : []).map((m) => nameOf(m) || t('people.unknownUserN', { n: ++n }));
}
