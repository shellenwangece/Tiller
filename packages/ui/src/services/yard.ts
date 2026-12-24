/** The group a service stands in on the yard, by what it reports (data, not names), and the sprite of its building. */
export const yardGroup = (kind: string | undefined): [name: string, sprite: string] =>
  kind === 'size' ? ['存储', 'rk-idle'] : kind === 'balance' ? ['余额', 'machine'] : kind === 'quota' ? ['配额', 'k-desk'] : kind === 'check' || kind === 'monitor' ? ['巡检', 'k-lens'] : ['其他', 'machine'];
