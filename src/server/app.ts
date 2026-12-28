import { existsSync } from 'node:fs';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { type PageInput, type Role, type SessionView, type Settings, WEBHOOK_EVENTS, type WebhookInput } from '../shared/types.js';
import { type Auth, SESSION_DAYS, type User } from './auth.js';
import type { Downloads, NewFile, UnpackChoice } from './downloads.js';
import { UserError } from './errors.js';
import { extractLinks } from './names.js';
import type { Network, NewRoute } from './network.js';
import { PAGE_KEYS } from './browser.js';
import { checkLinks } from './probe.js';
import type { Sites } from './sites/index.js';
import type { Unpacker } from './unpack.js';
import type { Webhooks } from './webhooks.js';

const COOKIE = 'kd_session';
const MAX_LINKS = 500;

const text = (max: number, min = 1) => ({ type: 'string', minLength: min, maxLength: max });
const id = { type: 'integer', minimum: 1 };
const object = (properties: Record<string, unknown>, required = Object.keys(properties)) => ({
  type: 'object',
  additionalProperties: false,
  properties,
  required,
});
const params = object({ id });
const webhook = object({
  name: text(60),
  url: text(2000),
  headers: { type: 'array', maxItems: 30, items: object({ name: text(100), value: text(4000, 0) }) },
  body: text(20_000, 0),
  events: { type: 'array', uniqueItems: true, minItems: 1, items: { enum: WEBHOOK_EVENTS } },
  enabled: { type: 'boolean' },
});
const credentials = object({ username: text(32), password: text(200) });

declare module 'fastify' {
  interface FastifyRequest {
    user: User;
  }
}

export interface Services {
  auth: Auth;
  network: Network;
  sites: Sites;
  downloads: Downloads;
  unpacker: Unpacker;
  webhooks: Webhooks;
  webDir: string | null;
}

export async function buildApp({ auth, network, sites, downloads, unpacker, webhooks, webDir }: Services): Promise<FastifyInstance> {
  const app = Fastify({ bodyLimit: 1024 * 1024, ajv: { customOptions: { removeAdditional: false } } });
  await app.register(cookie);
  app.decorateRequest('user', null as unknown as User);

  app.setErrorHandler((error: Error & { statusCode?: number; validation?: unknown }, _request, reply) => {
    if (error instanceof UserError) return reply.code(error.statusCode).send({ error: error.message });
    if (error.validation) return reply.code(400).send({ error: 'Some of the values are missing or not valid.' });
    if (error.statusCode && error.statusCode < 500) return reply.code(error.statusCode).send({ error: error.message });
    console.error(error);
    return reply.code(500).send({ error: 'Something went wrong. The server log has the details.' });
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header(
      'content-security-policy',
      "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    // Other websites can't send this header, so they can't act for a signed-in person.
    if (request.method !== 'GET' && request.method !== 'HEAD' && request.headers['x-kdownloader'] !== '1') {
      throw new UserError('This request did not come from KDownloader.', 403);
    }
  });

  const signIn = (request: FastifyRequest, reply: FastifyReply, token: string) =>
    reply.setCookie(COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: request.protocol === 'https',
      maxAge: SESSION_DAYS * 86_400,
    });

  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/session', async (request): Promise<SessionView> => ({
    setup: auth.needsSetup(),
    user: auth.userFor(request.cookies[COOKIE]),
  }));
  app.post<{ Body: { username: string; password: string } }>(
    '/api/setup',
    { schema: { body: credentials } },
    async (request, reply) => {
      const user = await auth.setup(request.body.username, request.body.password);
      signIn(request, reply, auth.startSession(user.id));
      return { ok: true };
    },
  );
  app.post<{ Body: { username: string; password: string } }>(
    '/api/login',
    { schema: { body: credentials } },
    async (request, reply) => {
      signIn(request, reply, await auth.login(request.body.username, request.body.password, request.ip));
      return { ok: true };
    },
  );

  await app.register(async (api) => {
    api.addHook('onRequest', async (request) => {
      const user = auth.userFor(request.cookies[COOKIE]);
      if (!user) throw new UserError('Sign in first.', 401);
      request.user = user;
    });

    api.post('/api/logout', async (request, reply) => {
      auth.endSession(request.cookies[COOKIE]!);
      reply.clearCookie(COOKIE, { path: '/' });
      return { ok: true };
    });
    api.put<{ Body: { password: string } }>(
      '/api/password',
      { schema: { body: object({ password: text(200) }) } },
      async (request, reply) => {
        await auth.setPassword(request.user.id, request.body.password);
        signIn(request, reply, auth.startSession(request.user.id));
        return { ok: true };
      },
    );

    api.get('/api/downloads', async (request) => downloads.view(request.user));
    api.post<{ Body: { text: string; routeId: number | null; password?: string } }>(
      '/api/check',
      { schema: { body: object({ text: text(500_000), routeId: { anyOf: [id, { type: 'null' }] }, password: text(500, 0) }, ['text', 'routeId']) } },
      async (request) => {
        const { routeId } = request.body;
        if (routeId !== null && !network.exists(routeId)) throw new UserError('That route no longer exists.');
        const links = extractLinks(request.body.text);
        if (!links.length) throw new UserError('No links found. They start with http:// or https://.');
        if (links.length > MAX_LINKS) throw new UserError(`Add at most ${MAX_LINKS} links at a time.`);
        return checkLinks(network, sites, links, routeId, request.body.password);
      },
    );
    api.post<{ Body: UnpackChoice & { folder: string; items: (NewFile & { routeId: number })[] } }>(
      '/api/downloads',
      {
        schema: {
          body: object({
            folder: text(500, 0),
            unpack: { type: 'boolean' },
            password: text(500, 0),
            deleteArchives: { type: 'boolean' },
            items: {
              type: 'array',
              minItems: 1,
              maxItems: MAX_LINKS,
              items: object(
                {
                  url: { ...text(8000), pattern: '^https?://' },
                  name: text(1000),
                  size: { type: 'integer', minimum: 0 },
                  routeId: id,
                  linkPassword: text(500, 0),
                  unnamed: { type: 'boolean' },
                },
                ['url', 'name', 'size', 'routeId'],
              ),
            },
          }),
        },
      },
      async (request) => {
        const items = request.body.items.map(({ routeId, ...file }) => {
          if (!URL.canParse(file.url)) throw new UserError('One of the links is not valid.');
          if (!network.exists(routeId)) throw new UserError('That route no longer exists.');
          return { file, routeId };
        });
        downloads.add(request.user, items, request.body.folder, request.body);
        return { ok: true };
      },
    );
    api.post<{ Params: { id: number }; Body: { text: string; password?: string } }>(
      '/api/downloads/:id/parts',
      { schema: { params, body: object({ text: text(500_000), password: text(500, 0) }, ['text']) } },
      async (request) => {
        const routeId = downloads.routeOf(request.user, request.params.id);
        const links = extractLinks(request.body.text);
        if (!links.length) throw new UserError('No links found. They start with http:// or https://.');
        if (links.length > MAX_LINKS) throw new UserError(`Add at most ${MAX_LINKS} links at a time.`);
        const { password = '' } = request.body;
        const checked = await checkLinks(network, sites, links, routeId, password);
        const bad = checked.find((link) => link.error);
        if (bad) throw new UserError(`${bad.name}: ${bad.error}`);
        const files = checked.map((link) => ({ ...link, linkPassword: link.locked ? password : '' }));
        downloads.addParts(request.user, request.params.id, files);
        return { ok: true };
      },
    );
    api.post<{ Params: { id: number }; Body: { password: string } }>(
      '/api/downloads/:id/unpack',
      { schema: { params, body: object({ password: text(500, 0) }) } },
      async (request) => {
        downloads.unpack(request.user, request.params.id, request.body.password);
        return { ok: true };
      },
    );
    api.post<{ Params: { id: number }; Body: { password: string } }>(
      '/api/downloads/:id/link-password',
      { schema: { params, body: object({ password: text(500) }) } },
      async (request) => {
        downloads.setLinkPassword(request.user, request.params.id, request.body.password);
        return { ok: true };
      },
    );
    api.get('/api/passwords', async (request) => unpacker.passwords(request.user.id));
    api.put<{ Body: { passwords: string[] } }>(
      '/api/passwords',
      { schema: { body: object({ passwords: { type: 'array', maxItems: 1000, items: text(500) } }) } },
      async (request) => {
        unpacker.savePasswords(request.user.id, request.body.passwords);
        return { ok: true };
      },
    );
    api.get('/api/webhooks', async (request) => webhooks.list(request.user.id));
    api.post<{ Body: WebhookInput }>('/api/webhooks', { schema: { body: webhook } }, async (request) => {
      webhooks.save(request.user.id, request.body);
      return { ok: true };
    });
    api.post<{ Body: WebhookInput }>('/api/webhooks/test', { schema: { body: webhook } }, async (request) => {
      await webhooks.test(request.body);
      return { ok: true };
    });
    api.put<{ Params: { id: number }; Body: WebhookInput }>(
      '/api/webhooks/:id',
      { schema: { params, body: webhook } },
      async (request) => {
        webhooks.save(request.user.id, request.body, request.params.id);
        return { ok: true };
      },
    );
    api.delete<{ Params: { id: number } }>('/api/webhooks/:id', { schema: { params } }, async (request) => {
      webhooks.remove(request.user.id, request.params.id);
      return { ok: true };
    });
    api.post('/api/downloads/pause', async (request) => {
      await downloads.pause(request.user);
      return { ok: true };
    });
    api.post('/api/downloads/resume', async (request) => {
      downloads.resume(request.user);
      return { ok: true };
    });
    api.post<{ Params: { id: number } }>('/api/downloads/:id/pause', { schema: { params } }, async (request) => {
      await downloads.pause(request.user, request.params.id);
      return { ok: true };
    });
    api.post<{ Params: { id: number } }>('/api/downloads/:id/resume', { schema: { params } }, async (request) => {
      downloads.resume(request.user, request.params.id);
      return { ok: true };
    });
    api.delete<{ Params: { id: number }; Querystring: { files: boolean } }>(
      '/api/downloads/:id',
      { schema: { params, querystring: object({ files: { type: 'boolean', default: false } }, []) } },
      async (request) => {
        await downloads.remove(request.user, request.params.id, request.query.files);
        return { ok: true };
      },
    );

    // The captcha browser: open a page, look at it, act on it.
    api.post<{ Params: { id: number }; Body: { width: number; height: number } }>(
      '/api/files/:id/page',
      {
        schema: {
          params,
          body: object({
            width: { type: 'integer', minimum: 320, maximum: 1600 },
            height: { type: 'integer', minimum: 320, maximum: 1200 },
          }),
        },
      },
      async (request) => {
        await downloads.openPage(request.user, request.params.id, request.body.width, request.body.height);
        return { ok: true };
      },
    );
    api.get<{ Params: { id: number }; Querystring: { after: number } }>(
      '/api/files/:id/page',
      { schema: { params, querystring: object({ after: { type: 'integer', minimum: 0 } }) } },
      async (request, reply) => {
        const { after } = request.query;
        const picture = await downloads.picture(request.user, request.params.id, after);
        reply.header('cache-control', 'no-store');
        if (!picture) return reply.code(410).send({ error: 'The page is closed.' });
        if (!picture.image || picture.count === after) return reply.code(204).send();
        return reply.header('x-picture', picture.count).type('image/jpeg').send(picture.image);
      },
    );
    const position = { type: 'number', minimum: 0, maximum: 4000 };
    api.post<{ Params: { id: number }; Body: { events: PageInput[] } }>(
      '/api/files/:id/page/input',
      {
        schema: {
          params,
          body: object({
            events: {
              type: 'array',
              maxItems: 200,
              items: {
                oneOf: [
                  object({ type: { enum: ['move', 'down', 'up', 'wheelUp', 'wheelDown'] }, x: position, y: position }),
                  object({ type: { const: 'text' }, text: text(1000) }),
                  object({ type: { const: 'key' }, key: { enum: PAGE_KEYS } }),
                ],
              },
            },
          }),
        },
      },
      async (request) => {
        await downloads.input(request.user, request.params.id, request.body.events);
        return { ok: true };
      },
    );
    api.post<{ Params: { id: number } }>('/api/files/:id/page/reload', { schema: { params } }, async (request) => {
      await downloads.reloadPage(request.user, request.params.id);
      return { ok: true };
    });
    api.delete<{ Params: { id: number } }>('/api/files/:id/page', { schema: { params } }, async (request) => {
      await downloads.closePage(request.user, request.params.id);
      return { ok: true };
    });

    // Everyone picks from the routes, but only an admin sees where they lead.
    api.get('/api/routes', async (request) => {
      const routes = network.list();
      if (request.user.role === 'admin') return routes;
      return routes.map((route) => ({ ...route, host: null, port: null, username: null, exitIp: null }));
    });

    await api.register(async (admin) => {
      admin.addHook('onRequest', async (request) => {
        if (request.user.role !== 'admin') throw new UserError('Only an admin can do this.', 403);
      });
      admin.post<{ Body: NewRoute }>(
        '/api/routes',
        {
          schema: {
            body: object(
              {
                name: text(60),
                type: { enum: ['http', 'socks5'] },
                host: { ...text(253), pattern: '^[A-Za-z0-9.:_-]+$' },
                port: { type: 'integer', minimum: 1, maximum: 65535 },
                username: { anyOf: [text(255, 0), { type: 'null' }] },
                password: { anyOf: [text(255, 0), { type: 'null' }] },
              },
              ['name', 'type', 'host', 'port'],
            ),
          },
        },
        async (request) => {
          const routeId = network.add(request.body);
          await network.check(routeId);
          return { id: routeId };
        },
      );
      admin.patch<{ Params: { id: number }; Body: { name: string } }>(
        '/api/routes/:id',
        { schema: { params, body: object({ name: text(60) }) } },
        async (request) => {
          network.rename(request.params.id, request.body.name);
          return { ok: true };
        },
      );
      admin.delete<{ Params: { id: number } }>('/api/routes/:id', { schema: { params } }, async (request) => {
        network.remove(request.params.id);
        return { ok: true };
      });
      admin.post('/api/routes/check', async () => {
        await network.checkAll();
        return { ok: true };
      });

      admin.get('/api/sites', async () => network.sites());
      const site = { ...text(253), pattern: '^[A-Za-z0-9.-]+$' };
      admin.put<{ Body: { host: string; routeId: number } }>(
        '/api/sites',
        { schema: { body: object({ host: site, routeId: id }) } },
        async (request) => {
          network.setSite(request.body.host.replace(/^www\./i, ''), request.body.routeId);
          return { ok: true };
        },
      );
      admin.delete<{ Params: { host: string } }>(
        '/api/sites/:host',
        { schema: { params: object({ host: site }) } },
        async (request) => {
          network.removeSite(request.params.host);
          return { ok: true };
        },
      );

      admin.get('/api/users', async () => auth.list());
      admin.post<{ Body: { username: string; password: string; role: Role } }>(
        '/api/users',
        { schema: { body: object({ username: text(32), password: text(200), role: { enum: ['admin', 'user'] } }) } },
        async (request) => {
          await auth.create(request.body.username, request.body.password, request.body.role);
          return { ok: true };
        },
      );
      admin.delete<{ Params: { id: number } }>('/api/users/:id', { schema: { params } }, async (request) => {
        if (request.params.id === request.user.id) throw new UserError("You can't remove your own account.");
        await downloads.stopUser({ id: request.params.id });
        auth.remove(request.params.id);
        return { ok: true };
      });

      admin.get('/api/settings', async () => downloads.settings());
      admin.put<{ Body: Settings }>(
        '/api/settings',
        {
          schema: {
            body: object({
              maxActive: { type: 'integer', minimum: 1, maximum: 20 },
              connections: { type: 'integer', minimum: 1, maximum: 16 },
            }),
          },
        },
        async (request) => {
          downloads.saveSettings(request.body);
          return { ok: true };
        },
      );
    });
  });

  if (webDir && existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir });
    app.setNotFoundHandler((request, reply) =>
      request.method === 'GET' && !request.url.startsWith('/api/')
        ? reply.sendFile('index.html')
        : reply.code(404).send({ error: 'Not found' }),
    );
  }
  return app;
}
