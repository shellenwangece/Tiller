/** One baked sprite: a strip of `n` frames, each `w` x `h` px, baked at `S` px per world unit, anchored at (ax, ay). */
export type SpriteMeta = { w: number; h: number; n: number; S: number; ax: number; ay: number; T?: number; nt?: number };

/** A level of baked sprites (1x, 2x, 4x) with the camera they were baked for. */
export type SpriteManifest = { az: number; el: number; r: [number, number, number] | number[]; u: [number, number, number] | number[]; img: Record<string, SpriteMeta> };
