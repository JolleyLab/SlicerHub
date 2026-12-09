/**
 * What others may see of a person (notes/user-search-design.md, "Emails are for platform
 * admins"). No imports, so routes and services that only need these don't load Keycloak or Payload.
 */

/** App admins and org admins: they find everyone and see everyone's email. */
export function isPlatformAdmin(req) {
    return req.user?.role === 'admin' || req.user?.role === 'org-admin';
}

/**
 * The name a person goes by, for showing to others: their preferred name if set, else first +
 * last; '' when neither is set. Never falls back to the username, which in this realm is the
 * email address.
 */
export function displayNameWithoutEmail(user) {
    return String(user?.preferredName || [user?.firstName, user?.lastName].filter(Boolean).join(' ')).trim();
}
