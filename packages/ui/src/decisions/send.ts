// Idempotency keys for decision commands; the request itself goes through the page's one connection module.
export { post, type Sent } from '../stream.ts';

/** A fresh idempotency key (pages on plain-http LAN addresses have no randomUUID). */
export const newKey = (): string => (typeof globalThis.crypto?.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`);
