import { mkdirSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { Aria2 } from './aria2.js';
import { Auth } from './auth.js';
import type { Config } from './config.js';
import { openDb } from './db.js';
import { Downloads } from './downloads.js';
import { Network } from './network.js';

export interface Server {
  app: FastifyInstance;
  stop: () => Promise<void>;
}

export async function startServer(config: Config): Promise<Server> {
  mkdirSync(config.downloadsDir, { recursive: true });
  const db = openDb(config.dataDir);
  const network = new Network(db, config.vpns, config.ipCheckUrl);
  const aria2 = new Aria2(config.dataDir, () => downloads.requeueActive());
  const downloads = new Downloads(db, aria2, network, config.downloadsDir);
  await aria2.start();
  downloads.start();
  const app = await buildApp({ auth: new Auth(db), network, downloads, webDir: config.webDir });
  await app.listen({ port: config.port, host: config.host });
  void network.checkAll().catch((error) => console.error(error));
  return {
    app,
    stop: async () => {
      await app.close();
      await downloads.stop();
      await aria2.stop();
      await network.stop();
      db.close();
    },
  };
}
