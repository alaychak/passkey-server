import { buildApp } from './app.ts';

const app = await buildApp();
const port = Number(process.env.PORT ?? 3000);

await app.listen({ port, host: '127.0.0.1' });
console.log(`Listening on http://localhost:${port}`);
