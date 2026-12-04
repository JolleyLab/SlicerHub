import config from '../config/index.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { getPublicAuthConfig } from '../auth/index.js';

export default function featuresRoutes(app) {
    app.get('/api/features', asyncHandler(async (_req, res) => {
        res.json({
            /** Case signup invite email delivery (SMTP). Copy-link works either way. */
            inviteEmail: Boolean(config.mail?.enabled && config.mail?.host),
            /** The SlicerWeb latest channel can be opened (otherwise it falls back to stable). */
            slicerWebLatest: config.slicerWeb.isLatestAvailable(),
            /** The channel a "Default" SlicerWeb choice opens (when latest is available). */
            slicerWebDefaultChannel: config.slicerWeb.defaultChannel === 'latest' ? 'latest' : 'stable',
            auth: getPublicAuthConfig()
        });
    }));
}
