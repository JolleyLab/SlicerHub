/**
 * English catalog for user-facing API errors (and similar client messages).
 * Internal console / FATAL strings stay at call sites.
 */
export default {
    http: {
        internal_error: 'Internal server error',
        route_not_found: 'Route {method} {path} not found'
    },
    avatar: {
        required: 'No file received.',
        invalid_type: 'The picture must be a PNG, JPEG, GIF, WebP or HEIC image.'
    },
    rate_limit: {
        generic: 'Too many requests',
        user_lookup: 'Too many searches. Please wait a moment and try again.'
    },
    user_lookup: {
        name_too_short: 'Enter at least 3 letters of a name.',
        not_found: 'That person could not be found.'
    },
    auth: {
        access_token_required: 'Access token required',
        session_invalid: 'Invalid or expired session',
        session_store_unavailable: 'Sign-in is temporarily unavailable. Please try again in a moment.',
        access_pending: 'Your account is waiting for approval',
        procedure_mode_ended: 'Procedure mode has ended and you have been signed out',
        popup_title: 'SlicerHub sign-in',
        // Sign-in popup's last page. It closes itself where the browser allows; the
        // *_open text replaces the first where it doesn't (iOS Safari keeps the tab open).
        popup_signed_in: 'You are signed in. You can close this window.',
        popup_signed_in_open: 'You are signed in. Switch back to your SlicerHub tab to continue.',
        popup_failed: 'Sign-in did not complete. You can close this window and try again.',
        popup_failed_open: 'Sign-in did not complete. Switch back to your SlicerHub tab and try again.',
        procedure_mode_disabled: 'Procedure mode is turned off on this server',
        procedure_mode_ack_required: 'Please confirm you understand how procedure mode works',
        session_inactivity_timeout: 'Session expired due to inactivity',
        token_expired: 'Token expired',
        session_expired: 'Session expired — please sign in again',
        admin_required: 'Admin access required',
        insufficient_role: 'You do not have the required org-level role for this action',
        origin_not_allowed: 'Request origin is not allowed',
        authentication_required: 'Authentication required',
        invalid_credentials: 'Invalid credentials',
        password_min_length: 'Password must be at least {min} characters long',
        password_min_length_short: 'Password must be at least {min} characters',
        first_name_required: 'First name is required',
        last_name_required: 'Last name is required',
        profile_update_empty: 'No profile fields to update',
        profile_requires_directus: 'Name is stored on your Directus account. Link Directus before editing profile.',
        account_link_broken: 'Linked product account is missing. Contact an administrator.',
        account_link_conflict: 'This email is already linked to a different Directus account. Contact an administrator.',
        email_not_verified: 'Email must be verified before this account can be linked.',
        email_linked_elsewhere: 'This email is already linked to another account',
        directus_email_required: 'Email is required when using Directus login',
        email_required: 'Email is required'
    },
    user: {
        not_found: 'User not found',
        not_found_for_email: 'No user for {email}',
        username_or_email_exists: 'Username or email already exists',
    },
    directus: {
        not_configured: 'Directus is not configured',
        url_not_configured: 'Directus is not configured (DIRECTUS_URL)',
        auth_not_configured: 'Directus auth is not configured (DIRECTUS_URL)',
        user_token_required: 'Directus user access token is required',
        account_no_email: 'Directus account has no email; cannot map to application user',
        profile_load_failed: 'Failed to load Directus user profile',
        login_missing_token: 'Directus login response missing access_token',
        login_no_session: 'Directus login did not return a session',
        link_required: 'This account is not linked to Directus. Sign in with your Directus credentials (or complete account setup) so collaboration features can act as you.',
        session_incomplete: 'Your session is incomplete. Please sign in again.',
        session_sign_in_once: 'Sign in once with your email and password so Cases can connect to your account.',
        session_expired: 'Your account connection expired. Please sign in again with your email and password.',
        session_refresh_after_password_failed: 'Password updated, but Cases could not refresh. Please sign in again.',
        session_confirm_failed: 'Could not confirm your account for this session. Please sign in again.',
        role_id_required: 'Directus role id is required (DIRECTUS_DEFAULT_ROLE_ID)',
        user_id_required: 'Directus user id is required',
        file_id_required: 'Directus file id is required',
        user_not_found_by_email: 'No Directus user found with that email',
        asset_download_token_required: 'Directus user access token is required to download assets',
        upload_token_required: 'Directus user access token is required to upload files',
        comments_token_required: 'Directus user access token is required for case comments',
        post_comment_token_required: 'Directus user access token is required to post comments',
        list_cases_token_required: 'Directus user access token is required to list cases',
        attachments_token_required: 'Directus user access token is required for attachments',
        delete_attachments_token_required: 'Directus user access token is required to delete attachments',
        create_case_token_required: 'Directus user access token is required to create a case',
        update_case_token_required: 'Directus user access token is required to update a case',
        create_attachments_token_required: 'Directus user access token is required to create attachments',
        case_no_updatable_fields: 'No updatable fields provided (title, description, status)',
        actor_directus_user_id_required: 'actorDirectusUserId is required',
        not_linked: 'Your account is not fully set up. Please contact an administrator.'
    },
    case: {
        id_required: 'Case is required.',
        case_id_required: 'caseId is required',
        email_required: 'Email is required.',
        invite_email_required: 'A valid email address is required',
        invite_pending_not_found: 'Pending invite not found',
        people_list_invalid: 'People list is invalid. Please try again.',
        case_and_file_required: 'Case and file are required.',
        file_required: 'A file is required.',
        title_required: 'Case title is required',
        title_empty: 'title cannot be empty',
        invite_pending_exists: 'That person already has a pending invite on this case',
        invite_forbidden: 'Only case admins and collaborators can invite users',
        member_already_exists: 'That person is already on this case',
        invite_approve_admin_only: 'Only case admins can approve invites',
        invite_reject_admin_only: 'Only case admins can reject invites',
        signup_invite_pending_exists: 'That email already has a pending invite on this case',
        signup_invite_not_found: 'Pending signup invite not found',
        signup_invite_directus_misconfigured: 'Account invites require Directus (DIRECTUS_URL, DIRECTUS_TOKEN, DIRECTUS_DEFAULT_ROLE_ID)',
        comment_text_required: 'Comment text is required',
        comment_too_long: 'Comment must be 5000 characters or less',
        attachment_not_found: 'Attachment not found',
        edit_conflict: 'This file was modified by someone else after you opened it.',
        attachment_not_on_case: 'Attachment not found on this case',
        download_forbidden: 'Only case admins and collaborators can download files',
        attachment_no_directus_file: 'Attachment has no Directus file',
        case_attachment_ids_required: 'caseId and attachmentId are required',
        case_and_file_ids_required: 'caseId and fileId are required',
        case_and_user_required: 'Case and user are required',
        collaborators_junction_unresolved:
            'Could not update people on this case. Directus did not return collaborator '
            + 'junction ids. Grant clinician Read on `case.collaborators` (fields id, role, '
            + 'directus_users_id), or Read on collection `case_directus_users`.',
        role_invalid: 'That role is not valid. Use admin, collaborator or read only.',
        last_admin_required: 'A case needs at least one admin.',
        people_update_failed: "Couldn't update people on this case. Please try again.",
        people_add_admin_only: 'Only case admins can add people directly',
        people_change_forbidden: 'Only case admins and collaborators can change people on this case',
        people_change_denied: "You don't have access to change people on this case.",
        people_add_needs_admin: 'Ask a case admin to approve new people on this case.',
    },
    upload: {
        token_invalid: 'The upload could not be verified. Refresh the page and try again.',
        file_not_linkable: "The file uploaded, but couldn't be linked to the case. Please try again, and contact an admin if it keeps happening.",
        method_not_allowed: 'Method not allowed',
        file_server_unreachable: "Couldn't reach the file server. Please try again."
    },

    file: {
        missing_on_server: "This file is missing from the server, so it can't be opened."
    },
    viewer: {
        start_failed: "Couldn't start the viewer. Please try again in a moment.",
        file_type_unsupported: "This file type can't be opened in the viewer yet.",
        session_token_missing: 'Viewer session is missing. Open the file again.',
        session_ended: 'The viewer session ended. Open the file again to continue.',
        case_access_lost: 'You no longer have access to this case, so the viewer was closed.'
    },
    admin: {
        provision_rate_limit: 'Too many provision requests. Please wait and try again.',
        require_password_change_body: 'emails array or allLinked:true is required',
        provision_unknown_method: 'Unknown provision method "{method}". Use temp_password or invite_email.',
        provision_password_too_short: 'temporaryPassword / USER_PROVISION_DEFAULT_PASSWORD must be at least 8 characters',
        provision_directus_required: 'User provision requires DIRECTUS_URL and DIRECTUS_TOKEN',
        provision_role_required: 'DIRECTUS_DEFAULT_ROLE_ID is required before provisioning users',
        provision_users_required: 'users array is required (e.g. [{ email }])',
        provision_batch_limit: 'Batch size limited to 200 users'
    },
    groups: {
        name_required: 'Group name is required',
        not_found: 'Group not found',
        member_not_found: 'Member not found in this group',
        user_not_found: 'That person could not be found.',
        user_id_required: 'A user ID or email address is required',
        already_member: 'That user is already a member of this group',
        cannotRemoveOwnManage: 'You cannot remove your own manage permission',
        lastMember: 'Cannot remove the last member of a capability group.',
        cannotDeleteCapabilityGroup: 'Cannot delete a capability group that still has members. Remove all members first.',
    },
    workflow: {
        startup_config_object: 'Startup configuration must be an object',
        startup_config_key: 'Startup configuration can’t include "{key}"',
        startup_config_value: 'Startup configuration has an invalid {key}',
        default_not_in_case: 'The default toolkit must be one of this case’s toolkits',
        allow_personal_boolean: 'allowPersonal must be true or false',
        icon_too_large: 'The icon can be at most {max} KB',
        icon_type: 'The icon must be a PNG, JPEG, GIF or WebP image',
        icon_not_found: 'This toolkit has no icon',
        request_not_public: 'Only public toolkits can be requested',
        already_in_case: 'This toolkit is already available in this case',
        declined_recently: 'This toolkit was declined less than a day ago. It can be requested again after that, or sooner if its owner updates it.',
        too_many_pending: 'You can have at most {max} requests waiting in this case. Cancel one to ask for another.',
        too_many_requests: 'Too many requests in a short time. Please wait a few minutes and try again.',
        request_not_found: 'This request no longer exists',
        open_with_invalid: 'That isn’t one of this case’s toolkits or viewers',
        open_with_file_not_found: 'File not found',
        open_with_not_allowed: 'Only the person who uploaded this file, or a case admin, can change what it opens with',
        decline_not_pending: 'Only a pending request can be declined',
        remove_pending: 'Decline a pending request instead of removing it',
        // Field names, for validation messages (`field` in utils/validation.js)
        fields: {
            name: 'Name',
            description: 'Description',
            visibility: 'Visibility',
            extensions: 'Extensions',
            file_types: 'File types',
            viewer: 'Viewer',
            decline_reason: 'Reason',
        },
        // The workflows every SlicerHub starts with (setup/workflowSeed.js)
        seed_slicerheart_name: 'SlicerHeart',
        seed_slicerheart_description: 'Cardiac tools: valves, chambers, devices and imaging formats such as Mimics projects.',
        seed_simplified_name: 'SlicerHeart – Simplified',
        seed_simplified_description: 'SlicerHeart, opening in its simplified viewer for reviewing.',
    },
    // utils/validation.js; {field} is a field's name, e.g. workflow.fields.name
    validation: {
        value: 'Value',
        required: '{field} is required',
        too_long: '{field} can be at most {max} characters',
        not_a_list: '{field} must be a list',
        invalid_name: '{field} has an invalid name: {name}',
        too_many: '{field} can have at most {max} entries',
        not_one_of: '{field} must be one of: {allowed}',
    },
    // utils/ownedDocs.js: documents a person owns and may make public
    owned_doc: {
        identity_required: 'A Keycloak identity is required',
        not_found: 'Not found',
        owner_only: 'Only the owner can change this',
    },
    registration: {
        not_found: 'Registration request not found',
        legacy_request: 'This request was made before sign-up moved to the sign-in page. Reject it and ask the person to request access again.',
        not_pending: 'This registration request is not in a pending state'
    }
};
