// Serves a built SPA the way production's nginx does: a path with no file behind it gets index.html, where a plain
// file server answers 404 and hides real-path links such as /splits/join/<token>. In Node, because the Playwright
// image carries no Python. usage: node spa-serve.mjs <port> <dir>
import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';

const [port, dir] = process.argv.slice(2);
const root = resolve(dir);

const TYPES = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.mjs': 'text/javascript',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
};

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

function fileOf(url) {
  const asked = normalize(join(root, decodeURIComponent(new URL(url, 'http://local').pathname)));
  if (asked !== root && !asked.startsWith(root + sep)) return join(root, 'index.html');
  // a folder answers with its own page: the guide lives at /guide/
  return [asked, join(asked, 'index.html')].find(isFile) ?? join(root, 'index.html');
}

createServer((request, response) => {
  const file = fileOf(request.url);
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' });
  if (request.method === 'HEAD') response.end();
  else createReadStream(file).pipe(response);
}).listen(Number(port));
