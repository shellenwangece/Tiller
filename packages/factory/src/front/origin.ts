// Where a sign-in comes from: what the request calls itself and, on Linux, which process of this machine holds the other
// end of its connection. This tells a person's browser from a program that signs in by itself. It is a warning, not a lock:
// a program of the same user can call itself a browser from a place this cannot see, and can change the files of the home.
import { readFile, readdir, readlink } from 'node:fs/promises';
import type { IncomingMessage } from 'node:http';
import { basename } from 'node:path';

/** `program`: the process at the other end, when it is one this user can see. `script`: it is not a person's browser. */
export type Origin = { agent: string; script: boolean; program?: string };

// Named are the programs, not the browsers: a browser nobody listed must not be locked out, and the process that holds
// its connection has often another name (GNOME Web: WebKitNetworkProcess).
const PROGRAMS = /^(curl|wget|node|nodejs|bun|deno|python[\d.]*|ruby[\d.]*|perl[\d.]*|php[\d.]*|java|pwsh|powershell|httpie|xh|socat|nc|ncat|netcat|openssl)$/i;
/** A switch of a browser that another program steers: a whole argument, so words in a prompt are none. */
const DRIVEN = /^--?(headless|remote-debugging-port|remote-debugging-pipe|enable-automation|marionette|juggler-pipe|inspector-pipe)(=.*)?$/;
/** A browser holds its connections in a helper; the switches stand on a process above it. */
const PARENTS = 6;

/** `args`: of the process and of those that started it. */
export type Peer = { name: string; pid: number; args: string[] };

async function argsFrom(pid: string): Promise<string[]> {
  const args: string[] = [];
  for (let at = pid, up = 0; Number(at) > 1 && up <= PARENTS; up += 1) {
    args.push(...(await readFile(`/proc/${at}/cmdline`, 'utf8').catch(() => '')).split('\0').filter(Boolean));
    // `pid (name) state parent ..`, and the name may hold blanks and brackets
    const stat = await readFile(`/proc/${at}/stat`, 'utf8').catch(() => '');
    at = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1] ?? '';
  }
  return args;
}

/** The process that holds the client end of a connection from this machine to our port. Undefined: not seen (another
 *  system, another user, the relay of Windows into WSL), or this process itself. */
export async function peerOf(clientPort: number, serverPort: number): Promise<Peer | undefined> {
  const hex = (p: number): string => `:${p.toString(16).toUpperCase().padStart(4, '0')}`;
  let inode: string | undefined;
  for (const table of ['/proc/net/tcp', '/proc/net/tcp6']) {
    const rows = (await readFile(table, 'utf8').catch(() => '')).split('\n').map((r) => r.trim().split(/\s+/));
    inode ??= rows.find((r) => r[1]?.endsWith(hex(clientPort)) && r[2]?.endsWith(hex(serverPort)))?.[9];
  }
  if (!inode || inode === '0') return undefined;
  const socket = `socket:[${inode}]`;
  // one process after another, its files at once: a sign-in waits for this
  const holds = async (pid: string): Promise<boolean> => {
    const fds = await readdir(`/proc/${pid}/fd`).catch(() => []);
    return (await Promise.all(fds.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => '')))).includes(socket);
  };
  // our own end is no peer, and no other process has to be asked then
  if (await holds('self')) return undefined;
  for (const pid of (await readdir('/proc').catch(() => [])).filter((n) => /^\d+$/.test(n))) {
    if (!(await holds(pid))) continue;
    const exe = await readlink(`/proc/${pid}/exe`).catch(() => '');
    const name = basename(exe) || (await readFile(`/proc/${pid}/comm`, 'utf8').catch(() => '')).trim();
    return { name, pid: Number(pid), args: await argsFrom(pid) };
  }
  return undefined;
}

export function originOf(agent: string, peer: Peer | undefined): Origin {
  const script = !agent.startsWith('Mozilla/') || agent.includes('Headless') || (peer !== undefined && (PROGRAMS.test(peer.name) || peer.args.some((a) => DRIVEN.test(a))));
  return { agent: agent.slice(0, 200), script, ...(peer ? { program: `${peer.name} (pid ${peer.pid})` } : {}) };
}

export async function originOfRequest(req: IncomingMessage): Promise<Origin> {
  const { remotePort, localPort } = req.socket;
  const peer = remotePort && localPort ? await peerOf(remotePort, localPort) : undefined;
  return originOf(req.headers['user-agent'] ?? '', peer);
}

/** In a few words, for a person: the program, else the browser and its system, else what the request calls itself. */
export function fromWords(o: Origin | undefined): string {
  if (!o) return '?';
  const a = o.agent;
  const browser = a.startsWith('Mozilla/') ? (/Edg\//.test(a) ? 'Edge' : /Firefox\//.test(a) ? 'Firefox' : /HeadlessChrome/.test(a) ? 'Headless Chrome' : /Chrome\//.test(a) ? 'Chrome' : /Safari\//.test(a) ? 'Safari' : 'browser') : a.split(' ')[0] || '?';
  const system = /Windows/.test(a) ? 'Windows' : /Android/.test(a) ? 'Android' : /iPhone|iPad/.test(a) ? 'iOS' : /Mac OS/.test(a) ? 'macOS' : /Linux/.test(a) ? 'Linux' : '';
  return [o.program, system ? `${browser} · ${system}` : browser].filter(Boolean).join(' · ');
}
