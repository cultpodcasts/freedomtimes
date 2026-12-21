import type { APIRoute } from 'astro';
import {
  REFRESH_TOKEN_COOKIE,
  clearAuthCookies,
  getAuthConfig,
  getCookieDeleteOptionsForHost,
} from '../../lib/auth';
import { refreshTokenCoalescer } from '../../lib/auth-refresh-coalesce';

export const GET: APIRoute = async (ctx) => {
  const config = getAuthConfig();
  const deleteOptionsList = getCookieDeleteOptionsForHost(ctx.url.hostname);
  const returnTo = `${ctx.url.origin}/`;

  // Stop an in-flight or replayed silent refresh in this isolate from re-setting
  // auth cookies after logout (logout does not revoke the refresh token at Auth0).
  const refreshToken = ctx.cookies.get(REFRESH_TOKEN_COOKIE)?.value;
  if (refreshToken) {
    await refreshTokenCoalescer.markLoggedOut(refreshToken);
  }

  clearAuthCookies(ctx.cookies, deleteOptionsList);

  const logoutUrl = new URL(`https://${config.domain}/v2/logout`);
  logoutUrl.searchParams.set('client_id', config.clientId);
  logoutUrl.searchParams.set('returnTo', returnTo);

  return ctx.redirect(logoutUrl.toString());
};
