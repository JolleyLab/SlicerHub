import { t } from '../i18n/index.js';

export const DEFAULT_MENU_KEY = 'cases';

/**
 * Nav items: Cases, Workflows, My Groups. Home is reached from the header link, so it has no
 * entry here. Labels are resolved via t() so locale packs take effect at call time.
 */
export function getAppMenuItems() {
    return Object.freeze([
        Object.freeze({ key: 'cases', label: t('nav.myCases') }),
        Object.freeze({ key: 'workflows', label: t('nav.workflows') }),
        Object.freeze({ key: 'my-groups', label: t('nav.myGroups') }),
    ]);
}
