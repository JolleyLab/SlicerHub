/**
 * The name a person goes by, for showing to others: their preferred name if set, else first +
 * last; '' when neither is set. Never falls back to the username, which in this realm is the
 * email address (emails are for platform admins: notes/user-search-design.md).
 * No imports, so services that only need a name don't load Keycloak or Payload.
 */
export function displayNameWithoutEmail(user) {
    return String(user?.preferredName || [user?.firstName, user?.lastName].filter(Boolean).join(' ')).trim();
}
