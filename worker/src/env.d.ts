// Runtime secrets configured via `wrangler secret put` or `.dev.vars`.
// Wrangler bindings (DB, ATTACHMENTS, CORS_ORIGIN) are generated in
// `worker-configuration.d.ts` via `npm run types` (`wrangler types`).
interface WorkerSecrets {
  AUTH_TOKEN?: string;
  ENCRYPTION_KEY?: string;
  TAVILY_API_KEY?: string;
}

declare namespace Cloudflare {
  interface Env extends WorkerSecrets {}
}

interface Env extends WorkerSecrets {}
