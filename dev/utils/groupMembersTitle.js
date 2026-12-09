import { t } from '../i18n/index.js';
import { memberNames } from './memberNames.js';

/**
 * Hover text listing the group members the viewer may see; the rest
 * (names hidden by the server) are only counted.
 */
export function groupMembersTitle(members, hiddenCount = 0) {
    const list = Array.isArray(members) ? members : [];
    const named = memberNames(list).map((name, i) => (list[i].email ? `${name} (${list[i].email})` : name));
    if (!named.length) {
        return hiddenCount > 0 ? t('people.groupMembersHidden', { n: hiddenCount }) : t('people.noGroupMembers');
    }
    const names = named.join(', ');
    return hiddenCount > 0
        ? t('people.groupMembersTitleMore', { names, n: hiddenCount })
        : t('people.groupMembersTitle', { names });
}
