/**
 * Collaborator management routes for Payload cases.
 *
 * Role storage: Keycloak Groups (case:{caseId}:{role}).
 * Pending invites (collaborator-submitted or admin signup invites) stored in case-invites Payload collection.
 */

import { authenticateToken } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { getPayloadClient, requirePayload } from '../payload/index.js';
import { NotFoundError, ValidationError, ConflictError } from '../utils/errors.js';
import { assertCaseAccess, getCaseRole, administeredCasesWhere } from '../utils/caseAccess.js';
import {
    CASE_ROLES,
    findUserByEmail,
    addUserToCaseGroup,
    removeUserFromAllCaseGroups,
    listCaseCollaborators,
    createKeycloakUser,
    sendExecuteActionsEmail,
    prepareAccountSetup,
    assignRealmRole,
    getKeycloakUser,
    getUsersWithRealmRole,
    isSiteAdminAccount,
    kcDisplayName,
} from '../services/keycloakAdmin.js';
import {
    listGroupAccessForCase,
    setGroupAccessForCase,
    removeGroupAccessForCase,
} from '../services/caseGroupAccess.js';
import { getGroup } from '../services/groupStore.js';
import { removeUnusedInviteeAccount } from '../services/inviteExpiry.js';
import config from '../config/index.js';
import { avatarUrlFor } from '../services/avatars.js';
import { SITE_ADMIN_CASE_ROLE } from '../utils/caseRoles.js';
import { bellCount } from '../utils/bellCount.js';
import { msg } from '../i18n/index.js';
import { getUnfindableSubs, searchUsersByName, findPersonToAdd, displayNameWithoutEmail, isPlatformAdmin, contactDetailsFor } from '../services/userDirectory.js';
import { emailLookupLimits, nameSearchLimits, addByEmailLimits } from '../middleware/userLookupLimits.js';

const GROUP_ID_PREFIX = 'group:';

function isGroupCollaboratorId(id) {
    return String(id || '').startsWith(GROUP_ID_PREFIX);
}

function groupIdFromCollaboratorId(id) {
    return String(id).slice(GROUP_ID_PREFIX.length);
}

/**
 * Collaborators on a case: individual Keycloak users (from case:{id}:{role}
 * groups) plus SlicerHub groups added as collaborators. Groups are shaped to
 * look like any other collaborator in the list — same id/role/display shape,
 * just `type: 'group'` and a member count instead of an email.
 * People's emails are left out unless the viewer may see them (contactDetailsFor), so every
 * response that returns the list (GET, PUT, group added) shows the same thing. The case's own
 * admins (`viewerIsCaseAdmin`) also see the email of anyone with no name yet: usually someone
 * they invited who hasn't set up their account, and whose email is in their invite list anyway.
 */
async function buildMergedCollaborators(caseId, req, { viewerIsCaseAdmin = false } = {}) {
    const describeMembers = makeGroupMemberDescriber(req);
    const [userCollaborators, groupAccess] = await Promise.all([
        listCaseCollaborators(caseId),
        listGroupAccessForCase(caseId),
    ]);

    const groupCollaborators = await Promise.all(groupAccess.map(async (access) => {
        const group = await getGroup(access.groupId).catch(() => null);
        const { members, hiddenCount } = await describeMembers(group);
        return {
            id: `${GROUP_ID_PREFIX}${access.groupId}`,
            type: 'group',
            groupId: access.groupId,
            displayName: group?.name || 'Unknown group',
            memberCount: group?.members?.length ?? null,
            members,
            hiddenMemberCount: hiddenCount,
            role: access.role,
        };
    }));

    // A site admin's row says so rather than a role (they're admin here whatever is stored). A
    // marker left by someone who no longer is gives read only until a role is assigned; the row
    // asks for one without saying why (their job change isn't the case's business).
    // Same check as access (isSiteAdminAccount), so the role counts when it comes through a group.
    const contactDetails = contactDetailsFor(req);
    const forViewer = (person) => (viewerIsCaseAdmin && !displayNameWithoutEmail(person) ? person : contactDetails(person));
    const withAvatars = await Promise.all(userCollaborators.map(async (c) => {
        const [avatarUrl, siteAdmin] = await Promise.all([avatarUrlFor(c.id), isSiteAdminAccount(c.id)]);
        return forViewer({ ...c, type: 'user', avatarUrl, siteAdmin, needsRole: c.role === SITE_ADMIN_CASE_ROLE && !siteAdmin });
    }));
    return [...withAvatars, ...groupCollaborators];
}

async function getPlatformAdminSubs() {
    const lists = await Promise.all(['app-org-admin', 'app-admin'].map(getUsersWithRealmRole));
    return new Set(lists.flat().map(u => u.id));
}

/**
 * Which of a group's members the viewer may see by name (hover text on the
 * group's row). Org/site admins see everyone, with email, so they can audit
 * membership; a group's own managers see everyone, as on the group page.
 * Anyone else sees group managers, org/site admins, and members who haven't
 * turned off "Allow others to find you by name" — the rest are just counted, so a case
 * admin linking a generic group ("Students") doesn't learn who opted out.
 */
function makeGroupMemberDescriber(req) {
    const viewerSub = req.user.keycloakSub;
    const platformAdminViewer = isPlatformAdmin(req);
    let adminSubsPromise = null;

    return async function describeMembers(group) {
        const all = group?.members || [];
        if (!all.length) return { members: [], hiddenCount: 0 };

        let visible = all;
        const seesAll = platformAdminViewer || all.some(m => m.kcSub === viewerSub && m.canManageGroup);
        if (!seesAll) {
            adminSubsPromise ??= getPlatformAdminSubs();
            const [adminSubs, unfindable] = await Promise.all([
                adminSubsPromise,
                getUnfindableSubs(all.map(m => m.kcSub)),
            ]);
            visible = all.filter(m => m.canManageGroup || adminSubs.has(m.kcSub) || !unfindable.has(m.kcSub));
        }

        const members = await Promise.all(visible.map(async (m) => {
            const kcUser = await getKeycloakUser(m.kcSub).catch(() => null);
            if (platformAdminViewer) {
                return { id: m.kcSub, displayName: kcUser ? kcDisplayName(kcUser) : m.kcSub, email: kcUser?.email || '' };
            }
            // Names only (preferred, then full): never the email or username (the username is the email).
            return { id: m.kcSub, displayName: displayNameWithoutEmail(kcUser) }; // '' when unnamed: the client labels it
        }));
        return { members, hiddenCount: all.length - visible.length };
    };
}


function requireKeycloak(req, res, next) {
    if (config.auth.provider !== 'keycloak') {
        return res.status(503).json({
            error: { message: 'Collaborator management requires Keycloak (AUTH_PROVIDER=keycloak)' }
        });
    }
    next();
}

function inviteExpiresAt() {
    const days = config.caseInviteTtlDays || 7;
    return new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
}

/**
 * Keycloak account setup: a new invitee gets an enabled account that can't sign in
 * until they verify their email and choose a password, via Keycloak's own emailed link.
 * Keycloak's email is generic (it can't name the case); the case is in their list once
 * they sign in. An invite that expires unused also removes that account
 * (services/inviteExpiry.js).
 */
const ACCOUNT_SETUP_ACTIONS = ['VERIFY_EMAIL', 'UPDATE_PASSWORD'];

async function sendAccountSetupEmail(kcUserId) {
    try {
        await sendExecuteActionsEmail(kcUserId, ACCOUNT_SETUP_ACTIONS, {
            lifespanSeconds: config.caseInviteTtlDays * 24 * 60 * 60,
        });
        return { sent: true };
    } catch (err) {
        console.warn('[invites] Keycloak account-setup email failed:', err.message);
        return { sent: false, error: 'Could not send the account setup email' };
    }
}

export default function caseCollaboratorsRoutes(app) {
    const auth = [authenticateToken, requirePayload, requireKeycloak];

    /**
     * Look up a Keycloak user by email (for the invite dialog search).
     * Returns basic profile if found, 404 if no account with that email.
     */
    app.get('/api/cases/lookup-user', ...auth, ...emailLookupLimits, asyncHandler(async (req, res) => {
        const email = String(req.query.email || '').trim().toLowerCase();
        if (!email || !email.includes('@')) {
            throw new ValidationError(msg('user_lookup.email_required'), null, 'user_lookup.email_required');
        }

        const user = await findUserByEmail(email);
        if (!user) throw new NotFoundError(msg('user_lookup.no_account'), null, 'user_lookup.no_account');

        res.json({ user });
    }));

    /**
     * Find people by the start of their first or last name (people dialog). Leaves out people
     * who turned off "Allow others to find you by name" (platform admins still find them),
     * and returns nothing past 5 matches. Results carry no email. The term stays out of the
     * access log (log_format path_only in nginx/default.conf); nginx's error log can still show
     * it if the request itself fails (e.g. backend down).
     */
    app.get('/api/cases/search-users', ...auth, ...nameSearchLimits, asyncHandler(async (req, res) => {
        const result = await searchUsersByName(req.query.name, { includeUnfindable: isPlatformAdmin(req) });
        if (result.tooShort) throw new ValidationError(msg('user_lookup.name_too_short'), null, 'user_lookup.name_too_short');
        res.set('Cache-Control', 'no-store');
        res.json({ users: result.users, hasMore: result.hasMore });
    }));

    /** The bell: invites awaiting approval on the cases the requester administers (the same cases as the list below). */
    app.get('/api/cases/invites/pending-count', ...auth, asyncHandler(async (req, res) => {
        res.set('Cache-Control', 'no-store');
        const administered = await administeredCasesWhere(req);
        if (!administered) return res.json(bellCount([]));
        // Fetch only the newest pending invite: its createdAt is when the latest one arrived, and
        // totalDocs still counts every match, so one small query gives both numbers the bell needs.
        const result = await getPayloadClient().find({
            collection: 'case-invites',
            where: { and: [administered, { status: { equals: 'pending_approval' } }] },
            sort: '-createdAt',
            limit: 1,
            depth: 0,
        });
        res.json({ count: Number(result.totalDocs) || 0, latestAt: result.docs[0]?.createdAt ?? null });
    }));

    /**
     * All pending_approval invites across cases where the current user is an admin.
     */
    app.get('/api/cases/invites/pending-approval', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const administered = await administeredCasesWhere(req);
        if (!administered) return res.json({ invites: [] });

        const result = await payload.find({
            collection: 'case-invites',
            where: { and: [administered, { status: { equals: 'pending_approval' } }] },
            sort: '-createdAt',
            limit: 100,
            depth: 1,
        });

        // Resolve display names for inviters and (if KC user) invitees
        const subs = [...new Set([
            ...result.docs.map(d => d.inviter_id),
            ...result.docs.map(d => d.keycloak_user_id),
        ].filter(Boolean))];
        const nameMap = {}; // names only: a username is an email here
        await Promise.all(subs.map(async (sub) => {
            const user = await getKeycloakUser(sub);
            if (user) nameMap[sub] = displayNameWithoutEmail(user) || null;
        }));
        // An existing account is shown by name only (it may have been found by name search).
        const hidesEmail = (doc) => doc.kind === 'existing' && Boolean(nameMap[doc.keycloak_user_id]);

        const describeMembers = makeGroupMemberDescriber(req);
        const groupInfoMap = {};
        await Promise.all(
            [...new Set(result.docs.filter(d => d.kind === 'group').map(d => d.group_id))]
                .map(async (groupId) => {
                    const group = await getGroup(groupId).catch(() => null);
                    const { members, hiddenCount } = await describeMembers(group);
                    groupInfoMap[groupId] = { name: group?.name || 'Unknown group', members, hiddenCount };
                })
        );

        const invites = result.docs.map(doc => ({
            id: String(doc.id),
            kind: doc.kind,
            status: doc.status,
            caseId: String(doc.case?.id ?? doc.case),
            caseTitle: doc.case?.title ?? null,
            inviteeEmail: doc.kind === 'group' || hidesEmail(doc) ? null : doc.invitee_email,
            inviteeName: doc.kind === 'group'
                ? groupInfoMap[doc.group_id].name
                : hidesEmail(doc) ? nameMap[doc.keycloak_user_id] : doc.invitee_email,
            groupId: doc.kind === 'group' ? doc.group_id : null,
            groupMembers: doc.kind === 'group' ? groupInfoMap[doc.group_id].members : undefined,
            groupHiddenMemberCount: doc.kind === 'group' ? groupInfoMap[doc.group_id].hiddenCount : undefined,
            inviterName: (doc.inviter_id && nameMap[doc.inviter_id]) || null,
            proposedRole: doc.role,
            createdAt: doc.createdAt,
        }));

        res.set('Cache-Control', 'no-store');
        res.json({ invites });
    }));

    /**
     * List all collaborators on a case.
     * Readable by any collaborator (including read_only).
     */
    app.get('/api/cases/:id/collaborators', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');

        await assertCaseAccess(doc, req, 'read_only');

        const [collaborators, ownerKc] = await Promise.all([
            getCaseRole(doc, req).then((role) => buildMergedCollaborators(req.params.id, req, { viewerIsCaseAdmin: role === 'admin' })),
            doc.owner_id ? getKeycloakUser(doc.owner_id).catch(() => null) : Promise.resolve(null),
        ]);

        const owner = ownerKc ? {
            id:          doc.owner_id,
            email:       ownerKc.email       || '',
            firstName:   ownerKc.firstName   || '',
            lastName:    ownerKc.lastName    || '',
            preferredName: ownerKc.preferredName || '',
            displayName: ownerKc.displayName || '',
            avatarUrl:   await avatarUrlFor(doc.owner_id),
        } : null;

        res.set('Cache-Control', 'no-store');
        res.json({
            collaborators,
            owner: contactDetailsFor(req)(owner),
        });
    }));

    /**
     * List pending invites for a case.
     * Admins see all pending; collaborators see only the ones they submitted.
     */
    app.get('/api/cases/:id/invites', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        const myRole = await assertCaseAccess(doc, req, 'read_only');
        const effectiveAdmin = myRole === 'admin';

        const actorSub = req.user.keycloakSub;
        const caseId   = parseInt(req.params.id, 10);

        const where = {
            and: [
                { case: { equals: caseId } },
                {
                    or: [
                        { status: { equals: 'pending_approval' } },
                        { status: { equals: 'pending_signup' } },
                    ],
                },
                ...((!effectiveAdmin && actorSub)
                    ? [{ inviter_id: { equals: actorSub } }]
                    : []),
            ],
        };

        const result = await payload.find({
            collection: 'case-invites',
            where,
            limit: 200,
            sort: 'createdAt',
        });

        const describeMembers = makeGroupMemberDescriber(req);
        const invites = await Promise.all(result.docs.map(async (inv) => {
            const base = {
                id:           inv.id,
                kind:         inv.kind,
                status:       inv.status,
                proposedRole: inv.role,
            };
            if (inv.kind === 'group') {
                const group = await getGroup(inv.group_id).catch(() => null);
                const { members, hiddenCount } = await describeMembers(group);
                return {
                    ...base,
                    groupId:      inv.group_id,
                    groupName:    group?.name || 'Unknown group',
                    groupMembers: members,
                    groupHiddenMemberCount: hiddenCount,
                };
            }
            // An existing account is shown by name: it may have been found by name search, and the
            // person looking may not know (or need) their email. Signup invites only have the email.
            if (inv.kind === 'existing' && inv.keycloak_user_id) {
                const name = displayNameWithoutEmail(await getKeycloakUser(inv.keycloak_user_id));
                if (name) return { ...base, inviteeName: name };
            }
            return { ...base, inviteeEmail: inv.invitee_email };
        }));

        res.set('Cache-Control', 'no-store');
        res.json({ invites });
    }));

    /**
     * Invite a user to a case by email, or by account id (someone found by name search).
     * An id must belong to an active, approved account; it never creates one.
     *
     * Admin actor + existing KC user → direct add to KC group.
     * Admin actor + unknown email   → create disabled KC user + send signup invite email.
     * Collaborator actor            → create a pending_approval invite record; admin must approve.
     */
    app.post('/api/cases/:id/invites', ...auth, ...addByEmailLimits, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');

        // Collaborators and admins can submit invites; read_only cannot
        await assertCaseAccess(doc, req, 'collaborator');

        const userId = String(req.body?.userId || '').trim();
        let email    = String(req.body?.email  || '').trim().toLowerCase();
        const role   = String(req.body?.role   || 'collaborator');

        if (!userId && (!email || !email.includes('@'))) {
            throw new ValidationError(msg('user_lookup.email_required'), null, 'user_lookup.email_required');
        }
        if (!CASE_ROLES.includes(role)) {
            throw new ValidationError(`Role must be one of: ${CASE_ROLES.join(', ')}`);
        }

        const actorSub   = req.user.keycloakSub;
        const caseId     = parseInt(req.params.id, 10);
        const actorIsAdmin = (await getCaseRole(doc, req)) === 'admin';

        // Collaborators cannot propose admin access — silently cap to collaborator.
        const effectiveRole = (!actorIsAdmin && role === 'admin') ? 'collaborator' : role;

        const user = await findPersonToAdd({ userId, email }, { includeUnfindable: isPlatformAdmin(req) });
        if (userId && !user) throw new NotFoundError(msg('user_lookup.not_found'), null, 'user_lookup.not_found');
        if (user) email = String(user.email || '').toLowerCase();

        // Prevent adding the owner as a collaborator
        if (user && doc.owner_id && doc.owner_id === user.id) {
            return res.status(409).json({
                error: { message: 'The case owner already has admin access' }
            });
        }

        // ── Collaborator path: queue for admin approval ──────────────────────
        if (!actorIsAdmin) {
            // By account or by email: an invite made before the person had an account only has the email.
            const samePerson = [
                ...(user ? [{ keycloak_user_id: { equals: user.id } }] : []),
                ...(email ? [{ invitee_email: { equals: email } }] : []),
            ];
            const existing = await payload.find({
                collection: 'case-invites',
                where: {
                    and: [
                        { case: { equals: caseId } },
                        { or: samePerson },
                        { or: [{ status: { equals: 'pending_approval' } }, { status: { equals: 'pending_signup' } }] },
                    ],
                },
                limit: 1,
            });
            if (existing.docs.length) {
                throw new ConflictError(msg('user_lookup.invite_pending'), 'INVITE_PENDING', 'user_lookup.invite_pending');
            }

            await payload.create({
                collection: 'case-invites',
                data: {
                    kind:          user ? 'existing' : 'signup',
                    status:        'pending_approval',
                    invitee_email: email,
                    inviter_id:    actorSub || null,
                    case:          caseId,
                    role:          effectiveRole,
                    keycloak_user_id: user?.id || null,
                },
            });

            return res.status(201).json({
                status:  'pending_approval',
                // Invited by email: the reply doesn't say whether there's an account. (Lookup and
                // the invite list do; addByEmailLimits bounds how fast emails can be tried.)
                // Found by name: described by name, as found.
                invitee: userId ? { id: user.id, name: displayNameWithoutEmail(user) } : { email },
            });
        }

        // ── Admin path: act immediately ──────────────────────────────────────
        if (!user) {
            const kcUser = await createKeycloakUser({ email, requiredActions: ACCOUNT_SETUP_ACTIONS });
            // A case admin's invite is the approval: the new account may use SlicerHub.
            await assignRealmRole(kcUser.id, 'app-user');
            await addUserToCaseGroup(kcUser.id, req.params.id, role);
            await payload.create({
                collection: 'case-invites',
                data: {
                    kind:             'signup',
                    status:           'pending_signup',
                    invitee_email:    email,
                    inviter_id:       actorSub || null,
                    case:             caseId,
                    role,
                    keycloak_user_id: kcUser.id,
                    expires_at:       inviteExpiresAt(),
                },
            });
            const emailResult = await sendAccountSetupEmail(kcUser.id);
            // No link to hand back: Keycloak's setup link only ever goes to the invitee.
            return res.status(201).json({
                status:     'signup_invite',
                emailSent:  emailResult.sent,
                emailError: emailResult.sent ? undefined : emailResult.error,
                invitee:    { email },
            });
        }

        // Known user — add directly
        await addUserToCaseGroup(user.id, req.params.id, role);
        res.status(201).json({ status: 'added', collaborator: contactDetailsFor(req)({ ...user, role }) });
    }));

    /**
     * Propose a SlicerHub group as a case collaborator.
     *
     * Admin actor       → linked immediately.
     * Collaborator actor → queued as a pending_approval invite; admin must approve.
     * Once linked, access tracks the group's membership dynamically — a
     * member added or removed later needs no further review.
     */
    app.post('/api/cases/:id/group-invites', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');

        // Collaborators and admins can propose groups; read_only cannot
        await assertCaseAccess(doc, req, 'collaborator');

        const groupId = String(req.body?.groupId || '').trim();
        const role    = String(req.body?.role    || 'collaborator');

        if (!groupId) throw new ValidationError('Group required');
        if (!CASE_ROLES.includes(role)) {
            throw new ValidationError(`Role must be one of: ${CASE_ROLES.join(', ')}`);
        }

        const group = await getGroup(groupId);
        if (!group) throw new NotFoundError('Group not found');

        const actorSub     = req.user.keycloakSub;
        const caseId       = parseInt(req.params.id, 10);
        const actorIsAdmin = (await getCaseRole(doc, req)) === 'admin';

        // Collaborators cannot propose admin access — silently cap to collaborator.
        const effectiveRole = (!actorIsAdmin && role === 'admin') ? 'collaborator' : role;

        const alreadyLinked = await listGroupAccessForCase(req.params.id);
        if (alreadyLinked.some(g => g.groupId === groupId)) {
            return res.status(409).json({ error: { message: 'That group is already a collaborator on this case' } });
        }

        // ── Collaborator path: queue for admin approval ──────────────────────
        if (!actorIsAdmin) {
            const existing = await payload.find({
                collection: 'case-invites',
                where: {
                    case:     { equals: caseId },
                    group_id: { equals: groupId },
                    status:   { equals: 'pending_approval' },
                },
                limit: 1,
            });
            if (existing.docs.length) {
                return res.status(409).json({ error: { message: 'A request to add that group is already pending approval' } });
            }

            await payload.create({
                collection: 'case-invites',
                data: {
                    kind:       'group',
                    status:     'pending_approval',
                    inviter_id: actorSub || null,
                    case:       caseId,
                    role:       effectiveRole,
                    group_id:   groupId,
                },
            });

            return res.status(201).json({
                status: 'pending_approval',
                group:  { id: groupId, name: group.name },
            });
        }

        // ── Admin path: act immediately ──────────────────────────────────────
        await setGroupAccessForCase(req.params.id, groupId, effectiveRole);
        const collaborators = await buildMergedCollaborators(req.params.id, req, { viewerIsCaseAdmin: true });
        res.status(201).json({
            status: 'added',
            group:  { id: groupId, name: group.name },
            collaborators,
        });
    }));

    /**
     * Approve a pending invite (admin only).
     * existing kind → add user to KC group immediately.
     * signup kind   → create KC user, add to group, send invite email.
     * group kind    → link the SlicerHub group to the case.
     */
    app.post('/api/cases/:id/invites/:inviteId/approve', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        await assertCaseAccess(doc, req, 'admin');

        const invite = await payload.findByID({ collection: 'case-invites', id: req.params.inviteId });
        if (!invite || String(invite.case?.id ?? invite.case) !== String(req.params.id)) {
            throw new NotFoundError('Invite not found');
        }
        if (invite.status !== 'pending_approval') {
            return res.status(409).json({ error: { message: 'Invite is not pending approval' } });
        }

        const email = invite.invitee_email;
        const role  = invite.role;
        const caseId = req.params.id;

        if (invite.kind === 'group') {
            const group = await getGroup(invite.group_id).catch(() => null);
            if (!group) {
                await payload.delete({ collection: 'case-invites', id: invite.id });
                return res.status(409).json({ error: { message: 'That group no longer exists' } });
            }
            await setGroupAccessForCase(caseId, invite.group_id, role);
            await payload.update({ collection: 'case-invites', id: invite.id, data: { status: 'accepted' } });
            return res.json({ status: 'approved', group: { id: invite.group_id, name: group.name } });
        }

        if (invite.kind === 'existing') {
            const kcUserId = invite.keycloak_user_id || (await findUserByEmail(email))?.id;
            if (!kcUserId) {
                return res.status(404).json({ error: { message: 'Could not find Keycloak account for that email' } });
            }
            await addUserToCaseGroup(kcUserId, caseId, role);
            await payload.update({ collection: 'case-invites', id: invite.id, data: { status: 'accepted' } });
            // No email: the approval list shows this person by name (they may have been found by name).
            return res.json({ status: 'approved', collaborator: { id: kcUserId, role } });
        }

        // signup kind: Keycloak account setup
        let kcUser = invite.keycloak_user_id
            ? { id: invite.keycloak_user_id, email }
            : await findUserByEmail(email);
        let needsSetup = true;
        if (!kcUser) {
            kcUser = await createKeycloakUser({ email, requiredActions: ACCOUNT_SETUP_ACTIONS });
        } else {
            // Left disabled by the older invite flow → enable for setup; already active → no setup.
            needsSetup = await prepareAccountSetup(kcUser.id, ACCOUNT_SETUP_ACTIONS);
        }
        await assignRealmRole(kcUser.id, 'app-user');
        await addUserToCaseGroup(kcUser.id, caseId, role);
        if (!needsSetup) {
            await payload.update({ collection: 'case-invites', id: invite.id, data: { status: 'accepted', keycloak_user_id: kcUser.id } });
            return res.json({ status: 'approved', collaborator: { id: kcUser.id, email, role } });
        }
        await payload.update({
            collection: 'case-invites',
            id: invite.id,
            data: {
                status:           'pending_signup',
                keycloak_user_id: kcUser.id,
                expires_at:       inviteExpiresAt(),
            },
        });
        const emailResult = await sendAccountSetupEmail(kcUser.id);
        res.json({
            status:     'signup_invite',
            emailSent:  emailResult.sent,
            emailError: emailResult.sent ? undefined : emailResult.error,
        });
    }));

    /**
     * Reject a pending invite (admin only).
     */
    app.post('/api/cases/:id/invites/:inviteId/reject', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');
        await assertCaseAccess(doc, req, 'admin');

        const invite = await payload.findByID({ collection: 'case-invites', id: req.params.inviteId });
        if (!invite || String(invite.case?.id ?? invite.case) !== String(req.params.id)) {
            throw new NotFoundError('Invite not found');
        }
        if (!['pending_approval', 'pending_signup'].includes(invite.status)) {
            return res.status(409).json({ error: { message: 'Invite cannot be rejected in its current state' } });
        }

        const wasWaitingForSignup = invite.status === 'pending_signup';
        await payload.update({
            collection: 'case-invites',
            id: invite.id,
            data: { status: 'rejected' },
        });

        // If a KC user was already added to the case group, remove them; an account made
        // only for this invite and never set up goes too (rejected first, so this invite
        // no longer counts as waiting on it).
        if (invite.keycloak_user_id && wasWaitingForSignup) {
            await removeUserFromAllCaseGroups(invite.keycloak_user_id, req.params.id).catch(() => {});
            await removeUnusedInviteeAccount(payload, invite.keycloak_user_id).catch((err) =>
                console.warn('[invites] Could not remove unused invitee account:', err.message));
        }

        res.json({ status: 'rejected' });
    }));

    /**
     * Bulk-update collaborators on a case (People dialog Save).
     * Body: { collaborators: [{ id, role }] }
     * `id` is either a Keycloak user ID, or a SlicerHub group ID prefixed
     * with "group:" (as returned by GET .../collaborators).
     * Reconciles both Keycloak groups (individual users) and case-group-access
     * records (SlicerHub groups):
     *   - Entries in the new list get their role set.
     *   - Entries not in the new list are removed.
     * Access: case admin only.
     */
    app.put('/api/cases/:id/collaborators', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');

        await assertCaseAccess(doc, req, 'admin');

        const incoming = req.body?.collaborators;
        if (!Array.isArray(incoming)) throw new ValidationError('collaborators must be an array');

        const currentUsers = await listCaseCollaborators(req.params.id);
        const userEntries = [];
        const groupEntries = [];
        for (const entry of incoming) {
            if (!entry.id) throw new ValidationError('Each collaborator must have an id');
            // The site admin marker can be kept as it is, never chosen.
            const keepsMarker = entry.role === SITE_ADMIN_CASE_ROLE
                && currentUsers.some((c) => c.id === String(entry.id) && c.role === SITE_ADMIN_CASE_ROLE);
            if (!keepsMarker && !CASE_ROLES.includes(entry.role)) {
                throw new ValidationError(`Invalid role "${entry.role}". Must be one of: ${CASE_ROLES.join(', ')}`);
            }
            if (isGroupCollaboratorId(entry.id)) {
                groupEntries.push({ groupId: groupIdFromCollaboratorId(entry.id), role: entry.role });
            } else {
                userEntries.push({ id: String(entry.id), role: entry.role });
            }
        }

        // Saving only changes roles and removes people: the dialog adds them through the invite
        // route (with its approval and find-by-name checks). Someone not on the case means the
        // dialog's list is out of date (they were removed meanwhile) or the request was made up;
        // either way, adding them here would bypass those checks or undo the removal. Checked
        // before anything changes, so nothing is half applied.
        if (userEntries.some((entry) => !currentUsers.some((c) => c.id === entry.id))) {
            throw new ConflictError(msg('user_lookup.list_changed'), 'LIST_CHANGED', 'user_lookup.list_changed');
        }

        // Groups must exist before we link them to the case
        const currentGroups = await listGroupAccessForCase(req.params.id);
        for (const entry of groupEntries) {
            const group = await getGroup(entry.groupId);
            if (!group) throw new ValidationError(`Group not found: ${entry.groupId}`);
        }

        // ── Reconcile individual Keycloak-group collaborators ────────────────
        const incomingUserIds = new Set(userEntries.map(c => c.id));

        for (const c of currentUsers) {
            if (!incomingUserIds.has(c.id)) {
                await removeUserFromAllCaseGroups(c.id, req.params.id);
            }
        }
        for (const entry of userEntries) {
            const existing = currentUsers.find(c => c.id === entry.id);
            if (!existing || existing.role !== entry.role) {
                await addUserToCaseGroup(entry.id, req.params.id, entry.role);
            }
        }

        // ── Reconcile SlicerHub group collaborators ──────────────────────────
        const incomingGroupIds = new Set(groupEntries.map(g => g.groupId));

        for (const g of currentGroups) {
            if (!incomingGroupIds.has(g.groupId)) {
                await removeGroupAccessForCase(req.params.id, g.groupId);
            }
        }
        for (const entry of groupEntries) {
            const existing = currentGroups.find(g => g.groupId === entry.groupId);
            if (!existing || existing.role !== entry.role) {
                await setGroupAccessForCase(req.params.id, entry.groupId, entry.role);
            }
        }

        const updated = await buildMergedCollaborators(req.params.id, req, { viewerIsCaseAdmin: true });
        res.json({ collaborators: updated });
    }));

    /**
     * Remove a single collaborator from a case — either an individual
     * (Keycloak user ID) or a SlicerHub group ("group:{id}").
     * Access: case admin only.
     */
    app.delete('/api/cases/:id/collaborators/:collaboratorId', ...auth, asyncHandler(async (req, res) => {
        const payload = getPayloadClient();
        const doc = await payload.findByID({ collection: 'cases', id: req.params.id });
        if (!doc) throw new NotFoundError('Case not found');

        await assertCaseAccess(doc, req, 'admin');

        const { collaboratorId } = req.params;
        if (isGroupCollaboratorId(collaboratorId)) {
            await removeGroupAccessForCase(req.params.id, groupIdFromCollaboratorId(collaboratorId));
        } else {
            await removeUserFromAllCaseGroups(collaboratorId, req.params.id);
        }
        res.status(204).end();
    }));
}
