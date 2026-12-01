// Runs the agreement page and its function on this computer, with agreements kept in memory.
// Used by the tests and for looking at the page before it is deployed:
//
//   node tests/dev-server.mjs --port 8899 --publisher <fingerprint>
//
// It serves static/ the way Netlify does and applies the page's headers from netlify.toml.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { BASE, handle, memoryStore } from '../netlify/agreements/core.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
};

async function pageHeaders() {
  const toml = await readFile(join(root, 'netlify.toml'), 'utf8');
  const block = /for = "\/agreement\/\*"\s+\[headers\.values\]([\s\S]*?)(?=\n\[|\n#|$)/.exec(toml);
  const headers = {};
  for (const match of (block ? block[1] : '').matchAll(/^\s*([A-Za-z-]+) = "(.*)"\s*$/gm)) headers[match[1]] = match[2];
  return headers;
}

export async function start({ port = 0, publishers = [], store = memoryStore(), now } = {}) {
  const agreementHeaders = await pageHeaders();
  const server = createServer(async (incoming, outgoing) => {
    const url = new URL(incoming.url, `http://${incoming.headers.host}`);
    try {
      if (url.pathname.startsWith(`${BASE}/`)) {
        const chunks = [];
        for await (const chunk of incoming) chunks.push(chunk);
        const request = new Request(url, {
          method: incoming.method, headers: incoming.headers,
          body: ['GET', 'HEAD'].includes(incoming.method) ? undefined : Buffer.concat(chunks),
        });
        const response = await handle(request, {
          store, publishers, client: { ip: incoming.socket.remoteAddress }, ...(now ? { now } : {}),
        });
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        outgoing.end(Buffer.from(await response.arrayBuffer()));
        return;
      }
      let path = normalize(decodeURIComponent(url.pathname));
      if (path.endsWith('/')) path += 'index.html';
      const file = join(root, 'static', path);
      if (!file.startsWith(join(root, 'static'))) throw new Error('outside');
      const content = await readFile(file);
      outgoing.writeHead(200, {
        'Content-Type': TYPES[extname(file)] || 'application/octet-stream',
        'X-Content-Type-Options': 'nosniff',
        ...(url.pathname.startsWith('/agreement/') ? agreementHeaders : {}),
      });
      outgoing.end(content);
    } catch {
      outgoing.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      outgoing.end('Not found');
    }
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return { server, store, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => server.close(done)) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const running = await start({ port: Number(value('--port') || 8899), publishers: [value('--publisher')].filter(Boolean) });
  console.log(running.url);
}
