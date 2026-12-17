import { withPayload } from '@payloadcms/next/withPayload'

/** @type {import('next').NextConfig} */
const nextConfig = {
    // Don't let `next dev` write an AGENTS.md into the project.
    agentRules: false,
    experimental: {
        agentUpgrade: false,
        // Allow imports from outside the project root (e.g. ../backend/src/payload/collections.js
        // which resolves to the /backend volume mount in Docker).
        // Needs webpack (--webpack in package.json): Turbopack can't load files outside the project.
        externalDir: true,
    },
}

export default withPayload(nextConfig)
