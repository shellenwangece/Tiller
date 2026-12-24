// The physical machines of the machine room: every machine that is read, and every host a runner names that is not one
// of them. Each gets one platform in the plant, this computer first.
export function bayIds(machines: string[], hosts: string[], local?: string): string[] {
  const all = [...new Set([...machines, ...hosts])];
  return all.sort((a, b) => Number(b === local) - Number(a === local));
}
