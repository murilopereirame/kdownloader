import { mkdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { Aria2 } from './aria2.js';
import { Auth } from './auth.js';
import { Browser } from './browser.js';
import type { Config } from './config.js';
import { openDb } from './db.js';
import { Downloads } from './downloads.js';
import { Network } from './network.js';
import { Relay } from './relay.js';
import { FlareSolverr } from './sites/flaresolverr.js';
import { Sites } from './sites/index.js';
import { Unpacker } from './unpack.js';
import { Webhooks } from './webhooks.js';

export interface Server {
  app: FastifyInstance;
  stop: () => Promise<void>;
}

export async function startServer(config: Config): Promise<Server> {
  mkdirSync(config.downloadsDir, { recursive: true });
  const db = openDb(config.dataDir);
  const network = new Network(db, config.vpns, config.ipCheckUrl);
  const aria2 = new Aria2(config.dataDir, () => downloads.requeueActive());
  const unpacker = new Unpacker(db);
  const flaresolverr = config.flaresolverrUrl ? new FlareSolverr(config.flaresolverrUrl, network) : null;
  const sites = new Sites(network, flaresolverr, config.sites);
  const relay = new Relay(network);
  const downloads = new Downloads(db, aria2, network, unpacker, sites, new Browser(config.browserPath), relay, config.downloadsDir);
  await aria2.start();
  downloads.start();
  await unpacker.start();
  const webhooks = new Webhooks(db);
  webhooks.start();
  const app = await buildApp({ auth: new Auth(db), network, sites, downloads, unpacker, webhooks, webDir: config.webDir });
  await app.listen({ port: config.port, host: config.host });
  void network.checkAll().catch((error) => console.error(error));
  return {
    app,
    stop: async () => {
      await app.close();
      await unpacker.stop();
      await downloads.stop();
      await webhooks.stop();
      await aria2.stop();
      await relay.stop();
      await network.stop();
      db.close();
    },
  };
}
