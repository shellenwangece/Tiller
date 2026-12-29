// The sign of life to a monitor outside (Healthchecks): it rings when the pings stop. Only the live Tiller sends it, or the
// monitor would stay green while the real one is down.
export class Beat {
  private warned = false;
  /** `url` is a secret: it is never logged, and neither is an error text that can carry it. */
  constructor(private readonly url: string | undefined, private readonly send: (url: string) => Promise<{ status: number }> = (u) => fetch(u, { signal: AbortSignal.timeout(20_000) })) {}
  async ping(): Promise<void> {
    if (!this.url?.trim()) return;
    const url = this.url.trim();
    // a connection that was lost while this process was busy says nothing about it: once more
    const status = await this.send(url).catch(() => this.send(url)).then((r) => r.status, () => 0);
    if (status >= 200 && status < 300) this.warned = false;
    else if (!this.warned) {
      this.warned = true;
      console.error(`heartbeat: ${status ? `the monitor answered ${status}` : 'the ping failed'}`);
    }
  }
}
