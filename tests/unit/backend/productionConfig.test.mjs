import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

// In production the backend refuses to start on missing or weak secrets. The checks run
// when the config module loads, so each case loads it in a fresh Node process.
const CONFIG = pathToFileURL(fileURLToPath(new URL('../../../backend/src/config/index.js', import.meta.url))).href;

const strong = () => crypto.randomBytes(32).toString('hex');
const PRODUCTION = {
    NODE_ENV: 'production',
    JWT_SECRET: strong(),
    AUTH_TOKEN_KEY: strong(),
    AUTH_PROVIDER: 'keycloak',
    KEYCLOAK_URL: 'http://keycloak:8080',
    KEYCLOAK_CLIENT_SECRET: strong(),
};

function startWith(overrides) {
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...PRODUCTION, ...overrides };
    for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key];
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(CONFIG)})`], {
        env, encoding: 'utf8',
    });
    return { started: result.status === 0, output: `${result.stdout}${result.stderr}` };
}

test('starts with every production secret set', () => {
    const { started, output } = startWith({});
    assert.ok(started, output);
});

test('refuses to start without AUTH_TOKEN_KEY', () => {
    const { started, output } = startWith({ AUTH_TOKEN_KEY: undefined });
    assert.equal(started, false);
    assert.match(output, /FATAL: AUTH_TOKEN_KEY must be set in production/);
});

test('refuses to start on a weak JWT_SECRET', () => {
    const { started, output } = startWith({ JWT_SECRET: 'dev-secret-CHANGE-IN-PRODUCTION' });
    assert.equal(started, false);
    assert.match(output, /FATAL: Set a strong random JWT_SECRET/);
});
