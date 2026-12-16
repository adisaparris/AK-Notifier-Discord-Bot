import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';
import { errorMessage, type Logger } from '../core/logger.js';
import {
  CALLBACK_PATH,
  SpotifyAppRejected,
  type SpotifyAuth,
} from '../providers/spotify/auth.js';
import { type DashboardDeps, registerDashboard } from './dashboard.js';
import { registerFiles } from './files.js';
import { LoginStates } from './login-states.js';
import { page, type PageBody } from './page.js';

// The private web server (PLAN.md section 8): the dashboard, its API, and
// the Spotify login.
//
// - It listens on 127.0.0.1 only, and `tailscale serve` gives it a private
//   HTTPS address. Tailscale adds the Tailscale-User-Login header, and
//   every request must carry the owner's login. That is safe only because
//   nothing else can reach the port, so never listen on 0.0.0.0 on the host.
// - Any request that changes something must come from the page's own Origin.
// - Never Tailscale Funnel, which would make it public.

export const DEFAULT_WEB_PORT = 8420;
export const DEFAULT_WEB_HOST = '127.0.0.1';
export const START_PATH = '/auth/spotify/start';

export interface WebOptions {
  /** The Tailscale login allowed in: OWNER_TAILSCALE_LOGIN. */
  ownerLogin: string | undefined;
  /** The address `tailscale serve` gives: PUBLIC_URL. */
  publicUrl: string | undefined;
  appSecret: string | undefined;
  spotify: SpotifyAuth | undefined;
  log: Logger;
  now: () => number;
  version: string;
  /** For dates on the pages. */
  timeZone: string;
  /** After a Spotify login, such as to tell the owner in Discord. */
  onSpotifyConnected?: (account: string, expiresAt: number) => void;
  /** The dashboard's API. Without it, only the Spotify login. */
  dashboard?: DashboardDeps;
  /** The built dashboard app (dist/dashboard). */
  appDir?: string;
}

/**
 * The dashboard's scripts and styles are files of its own; nothing inline
 * runs. Pictures are the cards drawn here, and artwork from the services
 * the follows come from (shown in lists, as Discord shows it).
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self'",
  "connect-src 'self'",
  "manifest-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ');

export function buildWeb(options: WebOptions): FastifyInstance {
  const app = Fastify({
    logger: false,
    trustProxy: false,
    bodyLimit: 64 * 1024,
  });
  const { log } = options;
  const states = options.appSecret
    ? safely(() => new LoginStates(options.appSecret ?? '', options.now))
    : undefined;
  const origin = originOf(options.publicUrl);
  const date = (time: number) =>
    new Intl.DateTimeFormat('en-US', {
      dateStyle: 'long',
      timeZone: options.timeZone,
    }).format(time);

  const send = (reply: FastifyReply, status: number, body: PageBody) =>
    reply
      .code(status)
      .type('text/html; charset=utf-8')
      .send(page(body, options.version));

  app.addHook('onSend', async (_request, reply) => {
    if (!reply.hasHeader('Cache-Control'))
      reply.header('Cache-Control', 'no-store');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('X-Content-Type-Options', 'nosniff');
    // The callback's address holds a one-time code: never pass it on.
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
  });

  // The owner, through Tailscale, and nobody else.
  app.addHook('onRequest', async (request, reply) => {
    const api = request.url.startsWith('/api/');
    const refuse = (status: number, body: PageBody) =>
      api
        ? reply.code(status).send({ problems: [{ message: body.lines[0] }] })
        : send(reply, status, body);
    if (!options.ownerLogin) {
      return refuse(503, {
        title: 'Not set up yet',
        lines: [
          'Add OWNER_TAILSCALE_LOGIN to .env on the server (docs/SETUP.md, section 8), then run scripts/deploy.sh.',
        ],
      });
    }
    const login = request.headers['tailscale-user-login'];
    if (
      typeof login !== 'string' ||
      login.trim().toLowerCase() !== options.ownerLogin.trim().toLowerCase()
    ) {
      log.warn('Refused a web request that is not from the owner', {
        path: request.url.split('?')[0],
        login: typeof login === 'string' ? login : 'none',
      });
      return refuse(403, {
        title: 'Not for you',
        lines: [
          'This page only opens for the owner, on their own devices, through Tailscale.',
        ],
      });
    }
    if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) {
      if (!origin || request.headers.origin !== origin) {
        return refuse(403, {
          title: 'Refused',
          lines: ['That request did not come from this page.'],
        });
      }
    }
    return undefined;
  });

  if (options.dashboard) registerDashboard(app, options.dashboard);
  registerFiles(app, {
    appDir: options.appDir,
    cardsDir: options.dashboard?.cards?.dir,
    fallback: () => page(home(), options.version),
  });

  // Without the built app: the plain page, with the Spotify login.
  function home(): PageBody {
    const spotify = options.spotify;
    const lines: string[] = [];
    let link: PageBody['link'];
    if (!spotify) lines.push('Spotify is not part of this version.');
    else {
      const problem = spotify.setupProblem();
      const status = spotify.status();
      if (problem) lines.push(problem);
      else if (status.connected) {
        lines.push(
          `Spotify is connected as ${status.account ?? 'your account'}. Reconnect by ${date(status.expiresAt)}.`,
        );
        link = { href: START_PATH, label: 'Reconnect Spotify' };
      } else {
        lines.push('Spotify is not connected, so podcasts can’t be followed.');
        link = { href: START_PATH, label: 'Connect Spotify' };
      }
    }
    lines.push(
      'The dashboard isn’t built in this copy: npm run build makes it.',
    );
    return { title: 'AK Notifier', lines, ...(link ? { link } : {}) };
  }

  app.get(START_PATH, async (_request, reply) => {
    const problem =
      options.spotify?.setupProblem() ??
      (states ? undefined : 'APP_SECRET is missing or too short.');
    if (!options.spotify || !states || problem) {
      return send(reply, 503, {
        title: 'Spotify isn’t set up',
        lines: [problem ?? 'Spotify is not part of this version.'],
      });
    }
    return reply.redirect(options.spotify.authorizeUrl(states.issue()), 302);
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>(
    CALLBACK_PATH,
    async (request, reply) => {
      const { code, state, error } = request.query;
      if (!options.spotify || !states) {
        return send(reply, 503, {
          title: 'Spotify isn’t set up',
          lines: ['Spotify is not part of this version.'],
        });
      }
      if (typeof state !== 'string' || !states.consume(state)) {
        return send(reply, 400, {
          title: 'That login link has expired',
          lines: ['Start again: it works for 10 minutes, once.'],
          link: { href: START_PATH, label: 'Connect Spotify' },
        });
      }
      if (error || typeof code !== 'string' || code === '') {
        return send(reply, 400, {
          title: 'Spotify wasn’t connected',
          lines: [
            error === 'access_denied'
              ? 'You chose not to allow it. Nothing was saved.'
              : `Spotify said: ${error ?? 'no code came back'}.`,
          ],
          link: { href: START_PATH, label: 'Try again' },
        });
      }
      try {
        const { account, expiresAt } = await options.spotify.connect(code);
        log.info('Spotify connected', { account });
        options.onSpotifyConnected?.(account, expiresAt);
        return await send(reply, 200, {
          title: 'Spotify is connected',
          lines: [
            `Connected as ${account}.`,
            `Spotify asks for a new login every 180 days: reconnect by ${date(expiresAt)}. I’ll remind you in Discord 14 and 3 days before.`,
            'Back in Discord, /follow now finds podcasts, and /setup can import the ones you saved.',
          ],
        });
      } catch (failure) {
        log.warn('Spotify login failed', { error: errorMessage(failure) });
        return send(reply, 502, {
          title: 'Spotify wasn’t connected',
          lines: [
            failure instanceof SpotifyAppRejected
              ? 'Spotify rejected the app’s ID or secret. Check SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env, and that the Redirect URI in the Spotify dashboard is exactly this server’s address followed by /auth/spotify/callback.'
              : errorMessage(failure),
          ],
          link: { href: START_PATH, label: 'Try again' },
        });
      }
    },
  );

  return app;
}

/** Starts listening. Never on all addresses unless WEB_HOST says so (Docker only). */
export async function startWeb(
  options: WebOptions & { host: string; port: number },
): Promise<FastifyInstance> {
  const app = buildWeb(options);
  await app.listen({ host: options.host, port: options.port });
  options.log.info('Web server listening', {
    address: `${options.host}:${options.port}`,
  });
  return app;
}

function originOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
}

function safely<T>(make: () => T): T | undefined {
  try {
    return make();
  } catch {
    return undefined;
  }
}
