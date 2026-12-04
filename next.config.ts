import type { NextConfig } from "next";

/**
 * Flow Studio — Next.js App Router configuration.
 *
 * The application is a single Next.js app:
 *  - `/`           -> the Flow Studio SPA (client-rendered, hash routing)
 *  - `/api/**`     -> the API route handlers (auth, workflows, executions,
 *                     connections, schedules, webhooks, billing, cron dispatch)
 *
 * Deploy targets: Vercel (serverless) or any Node host via `next start`
 * (the platform expects `output: "standalone"` for container packaging).
 * Database: Supabase Postgres in production (DATABASE_URL), local SQLite in
 * development (see server/db/).
 */
const nextConfig: NextConfig = {
  output: "standalone",
  typescript: {
    // Type-safety is enforced by CI (`bun run typecheck`); do not block
    // serverless deployments on incidental type debt.
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
