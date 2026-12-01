import { authenticateToken } from '../middleware/authMiddleware.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { findAvatarKey } from '../services/avatars.js';
import { sendStoredImage } from '../utils/storedImage.js';

export default function userRoutes(app) {
    /**
     * Serve another user's avatar by Keycloak sub. Requires authentication.
     * Returns 404 if the sub is invalid or no avatar has been uploaded.
     */
    app.get('/api/users/:sub/avatar', authenticateToken, asyncHandler(async (req, res) => {
        const sub = req.params.sub;
        if (!sub || sub.length > 128) return res.status(404).end();
        const key = await findAvatarKey(sub);
        if (!key) return res.status(404).end();
        return sendStoredImage(res, key);
    }));
}
