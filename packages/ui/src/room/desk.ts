/** The acceptance desk among a line's stations: where a verifier stands. A line with neither kind has none. */
export const deskOf = (stations: readonly { id: string; kind: string }[]): string | undefined => (stations.find((s) => s.kind === 'accept') ?? stations.find((s) => s.kind === 'gate'))?.id;
