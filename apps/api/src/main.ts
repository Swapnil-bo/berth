import { buildApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
const app = await buildApp(config);
await app.listen({
  port: config.PORT,
  host: config.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1',
});
