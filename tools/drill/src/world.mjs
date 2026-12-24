// Loaded before everything else in a Tiller under drill and in its reading process (NODE_OPTIONS): the clock of the machine as
// the drill sets it, and a network that ends at the drill. Whatever would go to another host is refused, always.
import { existsSync, readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import tls from 'node:tls';

const root = process.env.DRILL_ROOT;
const text = (name) => {
  try {
    return readFileSync(`${root}/${name}`, 'utf8').trim();
  } catch {
    return '';
  }
};

let ahead = 0;
let read = -Infinity;
const RealDate = Date;
/** The file `clock` holds how many ms the clock of the machine is ahead. */
const now = () => {
  if (performance.now() - read > 50) {
    read = performance.now();
    ahead = Number(text('clock')) || 0;
  }
  return RealDate.now() + ahead;
};
globalThis.Date = class Date extends RealDate {
  constructor(...a) {
    super(...(a.length ? a : [now()]));
  }
  static now() {
    return now();
  }
};

const here = (host) => ['127.0.0.1', 'localhost', '::1'].includes(String(host ?? 'localhost'));
/** GitHub is the server of the drill while the file `github` holds its port; without it nobody answers, as with a dead line. */
https.request = (url, options, done) => {
  const u = new URL(String(url));
  const port = text('github');
  const to = u.host === 'api.github.com' && port ? `http://127.0.0.1:${port}${u.pathname}${u.search}` : 'http://127.0.0.1:1/';
  const { agent: _, ...rest } = options;
  return http.request(to, rest, done);
};
https.get = () => {
  throw new Error('drill: no network');
};
tls.connect = () => {
  throw new Error('drill: no network');
};
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...a) {
  const o = Array.isArray(a[0]) ? a[0][0] : a[0];
  if (o && typeof o === 'object' && !o.path && !here(o.host)) throw new Error(`drill: no network, not to ${o.host}`);
  return connect.apply(this, a);
};
syncBuiltinESMExports();
if (!root || !existsSync(root)) throw new Error('DRILL_ROOT names the folder of the drill');
