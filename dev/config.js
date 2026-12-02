/**
 * Application configuration
 * This file centralizes environment-specific settings for easier deployment
 */

// API Base URL - defaults to empty string (relative URL) so requests go through nginx
// When the frontend runs outside Docker (no nginx in front), set API_URL=http://localhost:8080
// For production, set API_URL environment variable before bundling
export const API_URL = typeof process !== 'undefined' && process.env && process.env.API_URL
    ? process.env.API_URL
    : '';

// Trame Server URL - used for iframe previews
export const TRAME_URL = typeof process !== 'undefined' && process.env && process.env.TRAME_URL
    ? process.env.TRAME_URL
    : '/trame';

export default {
    API_URL,
    TRAME_URL
};
