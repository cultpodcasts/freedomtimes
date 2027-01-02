import { newsletter } from '@cultpodcasts/emdash-newsletter';
import { defineConfig } from 'astro/config';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import cloudflare from '@astrojs/cloudflare';
import react from '@astrojs/react';
import emdash from 'emdash/astro';
import { d1, r2 } from '@emdash-cms/cloudflare';
import { cloudflareEmail } from '@emdash-cms/cloudflare/plugins';
import { embedsPlugin } from '@emdash-cms/plugin-embeds';
import {
  OAUTH_WELL_KNOWN_ALIAS_ENDPOINT,
  OAUTH_WELL_KNOWN_ALIAS_PATTERNS,
  OAUTH_WELL_KNOWN_ROUTE_MANIFEST,
  oauthWellKnownRouteRows,
} from './src/lib/oauth-well-known-paths';
import { SITE_DISPLAY_NAME } from './src/lib/site-brand';
import { magicLinkAndroidSchemePlugin } from './src/vite/magic-link-android-scheme-plugin';

// Newsletter (#256, web/docs/STAGING_ACCESS.md): off unless the build sets FT_NEWSLETTER=on, which only
// the staging deploy does. Production builds register no plugin and no /newsletter route.
const newsletterEnabled = (process.env.FT_NEWSLETTER ?? '').trim().toLowerCase() === 'on';
const newsletterPluginPath = fileURLToPath(new URL('./src/newsletter/plugin.ts', import.meta.url));
const newsletterPagePath = fileURLToPath(new URL('./src/newsletter/page.ts', import.meta.url));

const libsqlShimPath = fileURLToPath(new URL('./src/shims/kysely-libsql.ts', import.meta.url));
// Site-local native plugin: purges the anonymous reader page cache on content changes.
// Forward slashes: EmDash interpolates entrypoints into an import string (Windows deploys).
const pageCachePurgePluginPath = fileURLToPath(
  new URL('./src/plugins/page-cache-purge.ts', import.meta.url),
).replace(/\\/g, '/');
// Site-local native plugin: admin-only "Post to Bluesky" (#21) and "Post to X" (#20) panels in the post editor.
const socialSharePluginPath = fileURLToPath(
  new URL('./src/plugins/social-share.ts', import.meta.url),
).replace(/\\/g, '/');
// Site-local native plugin: refuses to publish or schedule oversize share images (#258).
const socialImageGatePluginPath = fileURLToPath(
  new URL('./src/plugins/social-image-gate.ts', import.meta.url),
).replace(/\\/g, '/');
// Site-local native plugin: on production publish, post to X and Bluesky when secrets exist.
const xAutoPostPluginPath = fileURLToPath(
  new URL('./src/plugins/x-auto-post.ts', import.meta.url),
).replace(/\\/g, '/');
const libsqlShimEntryUrl = new URL('./src/shims/kysely-libsql.ts', import.meta.url).href;

// Build-time Turso is required for `.emdash/migrations.json` + `emdash migrate`.
// The libsql shim still prefers Cloudflare Worker secrets at runtime.
const tursoDatabaseUrl =
  process.env.TURSO_DATABASE_URL?.trim() || 'libsql://unused-at-build.invalid';

/**
 * Content database backend (23 Nov 2026 D1 fallback).
 * Build/deploy with FT_CONTENT_BACKEND=d1 to use the official EmDash D1 adapter
 * (`d1({ binding: "EMDASH" })`) and a wrangler D1 binding. Default (and swap-back)
 * is `turso`, which keeps the existing request-scoped libsql shim and TURSO_* secrets.
 * Runtime wrangler var FT_CONTENT_BACKEND should match the build. Rollback to a
 * prior Worker version also returns production/staging to Turso without a new build.
 */
function resolveContentBackend(): 'd1' | 'turso' {
  const raw = (process.env.FT_CONTENT_BACKEND ?? 'turso').trim().toLowerCase();
  if (raw === 'd1') return 'd1';
  if (raw === 'turso') return 'turso';
  throw new Error(
    `FT_CONTENT_BACKEND must be "d1" or "turso" (got ${JSON.stringify(process.env.FT_CONTENT_BACKEND)}).`,
  );
}

const contentBackend = resolveContentBackend();

const emdashTursoDatabase = {
  entrypoint: libsqlShimEntryUrl,
  config: {
    url: tursoDatabaseUrl,
    authToken: process.env.TURSO_AUTH_TOKEN?.trim() || '',
  },
  type: 'sqlite',
  // Fresh libsql client per request (see createRequestScopedDb in the shim).
  // Without this, EmDash uses isolate-wide getDb() and staging HTML hangs.
  supportsRequestScope: true,
  // Keep the Worker shim for runtime secrets; official libSQL executor writes
  // .emdash/migrations.json so `npx emdash migrate` can apply against Turso.
  // EmDash 1.0 moved this executor under emdash/internal/ (not a public import).
  migrations: {
    entrypoint: 'emdash/internal/db/libsql-migrations',
    manifestConfig: {
      url: tursoDatabaseUrl,
      authTokenEnv: 'TURSO_AUTH_TOKEN',
    },
  },
} as const;

// Sessions disabled for the fallback: all queries go to the D1 primary. Avoids
// Sessions-API hangs and is enough for a temporary read-mostly outage window.
const emdashD1Database = d1({ binding: 'EMDASH', session: 'disabled' });

const emdashDatabase = contentBackend === 'd1' ? emdashD1Database : emdashTursoDatabase;

const emdashStorage = r2({ binding: 'MEDIA' });
const libsqlClientWebPath = fileURLToPath(
  new URL('./node_modules/@libsql/client/lib-esm/web.js', import.meta.url),
);
const isAstroDev = process.argv.includes('dev') && !process.argv.includes('build');
if (isAstroDev && contentBackend === 'turso' && /emdash-production/i.test(tursoDatabaseUrl)) {
  throw new Error(
    'astro dev refuses TURSO_DATABASE_URL that looks like production EmDash (migrations.dev is auto). Use a local or staging URL.',
  );
}

// https://astro.build/config
export default defineConfig({
  output: 'server',
  // EmDash auth uses Astro sessions (cookie `astro-session` → KV `SESSION`).
  // Default cookie has no Max-Age (browser session only); Capacitor WebViews can
  // drop those when the process is reclaimed. Persist for 14 days like Auth0 refresh.
  session: {
    cookie: {
      name: 'astro-session',
      sameSite: 'lax',
      // Adapter sets Secure in production; keep Path=/ (Astro session default).
      maxAge: 60 * 60 * 24 * 14,
    },
  },
  vite: {
    envPrefix: ['PUBLIC_', 'FT_', 'GITHUB_'],
    // The same switch as the plugin and the /newsletter route, for the footer's signup link (#327).
    define: { 'import.meta.env.FT_NEWSLETTER_ENABLED': JSON.stringify(newsletterEnabled) },
    resolve: {
      alias: {
        '@libsql/kysely-libsql': libsqlShimPath,
        '@libsql/client/web': libsqlClientWebPath,
        // shared/push lives outside web/; Rolldown resolves bare imports from
        // that file, not web/node_modules. Alias the package names to the same
        // entry files Node/Vite would pick from web/ (jose has no root index).
        jose: fileURLToPath(new URL('./node_modules/jose/dist/webapi/index.js', import.meta.url)),
        'webpush-webcrypto': fileURLToPath(
          new URL('./node_modules/webpush-webcrypto/lib/webpush.js', import.meta.url),
        ),
      },
    },
    ssr: {
      external: ['cloudflare:workers'],
      noExternal: ['@libsql/kysely-libsql', '@libsql/client', '@libsql/client/web'],
    },
    plugins: [
      // EmDash has no magic-link URL builder — rewrite email href for Capacitor Android.
      magicLinkAndroidSchemePlugin(),
    ],
    build: {
      // EmDash admin PluginRegistry client bundle is ~7.5 MB (all CMS field plugins); splitting needs emdash lazy routes.
      chunkSizeWarningLimit: 8192,
    },
  },
  integrations: [
    react(),
    ...(newsletterEnabled
      ? [
          {
            name: 'freedomtimes-newsletter-page',
            hooks: {
              'astro:config:setup'({ injectRoute }: { injectRoute: (route: { pattern: string; entrypoint: string; prerender: boolean }) => void }) {
                injectRoute({ pattern: '/newsletter', entrypoint: newsletterPagePath, prerender: false });
              },
            },
          },
        ]
      : []),
    {
      name: 'freedomtimes-oauth-well-known-aliases',
      hooks: {
        'astro:config:setup'({ injectRoute }) {
          for (const pattern of OAUTH_WELL_KNOWN_ALIAS_PATTERNS) {
            injectRoute({ pattern, entrypoint: OAUTH_WELL_KNOWN_ALIAS_ENDPOINT });
          }
        },
        'astro:routes:resolved'({ routes }) {
          const dest = fileURLToPath(new URL(`./${OAUTH_WELL_KNOWN_ROUTE_MANIFEST}`, import.meta.url));
          mkdirSync(dirname(dest), { recursive: true });
          writeFileSync(
            dest,
            `${JSON.stringify(
              oauthWellKnownRouteRows(
                routes.map((route) => ({ pattern: route.pattern, entrypoint: route.entrypoint })),
              ),
              null,
              2,
            )}\n`,
          );
        },
      },
    },
    emdash({
      mcp: true,
      // [ft-mw] logs only. Do not run `emdash/internal/middleware/redirect` here:
      // its getDb() singleton hangs later HTML requests on workerd.
      // Official redirect stays after getRuntime (scoped db).
      middleware: {
        outer: './src/emdash-outer-middleware.ts',
      },
      database: emdashDatabase,
      // Staging/production must not auto-migrate on first request. Deploy
      // scripts apply `npx emdash migrate` after Turso backup, then `--check`.
      // `dev: "auto"` is local-only: astro.config refuses production-looking
      // TURSO_DATABASE_URL so a mixed .env.dev cannot auto-migrate prod.
      migrations: {
        runtime: 'check',
        dev: 'auto',
      },
      storage: emdashStorage,
      // Official Cloudflare Email Sending provider for EmDash magic links / invites.
      // Activate under Admin → Extensions, then Settings → Email after deploy.
      // Requires Worker send_email binding EMAIL (wrangler.jsonc) + domain onboard.
      // Capacitor Android: magic-link Sign-in button uses HTTPS lander
      // /auth/native-magic-link (see magicLinkAndroidSchemePlugin + native-android-magic-link.ts).
      plugins: [
        cloudflareEmail({
          from: { email: 'noreply@freedomtimes.news', name: SITE_DISPLAY_NAME },
          replyTo: 'privacy@freedomtimes.news',
          binding: 'EMAIL',
        }),
        // Official embed blocks (youtube, vimeo, tweet, bluesky, mastodon, linkPreview, gist).
        // Reader: EmDash PortableText merges plugin components; FT keeps audio override only.
        embedsPlugin(),
        ...(newsletterEnabled
          ? [newsletter({ entrypoint: newsletterPluginPath, privacyUrl: '/privacy-policy' })]
          : []),
        // Bumps the page-cache epoch (KV) on publish/unpublish/delete/restore and
        // on saves of published entries. No-op unless PAGE_CACHE=on (production).
        {
          id: 'ft-page-cache-purge',
          version: '1.0.0',
          entrypoint: pageCachePurgePluginPath,
          format: 'native',
          options: {},
          capabilities: ['content:read'],
        },
        // Admin-only "Post to Bluesky" / "Post to X" editor panels (web/docs/SOCIAL_SHARING.md).
        // Private route (Admin + CSRF header); production only; posts only on confirm.
        {
          id: 'ft-social-share',
          version: '1.0.0',
          entrypoint: socialSharePluginPath,
          format: 'native',
          options: {},
          capabilities: ['content:read', 'network:request'],
          // Keep in sync with SOCIAL_SHARE_ALLOWED_HOSTS (image download + APIs).
          allowedHosts: ['bsky.social', 'api.x.com', 'freedomtimes.news', 'staging.freedomtimes.news'],
        },
        // Publish logs the X and Bluesky intent links and does not post.
        // The editor offers the links. See web/docs/X_AUTO_POST.md.
        {
          id: 'ft-x-auto-post',
          version: '1.0.0',
          entrypoint: xAutoPostPluginPath,
          format: 'native',
          options: {},
          capabilities: ['content:read', 'network:request'],
          allowedHosts: ['api.x.com', 'bsky.social'],
        },
        // Publish and schedule are refused while a share image is 1,000,000 bytes or more (#258).
        {
          id: 'ft-social-image-gate',
          version: '1.0.0',
          entrypoint: socialImageGatePluginPath,
          format: 'native',
          options: {},
          capabilities: ['hooks.content-policy:register', 'media:read', 'media:bytes:read'],
        },
      ],
    }),
  ],
  adapter: cloudflare({ configPath: './wrangler.build.jsonc' }),
});
