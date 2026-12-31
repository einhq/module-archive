/**
 * What pictures show, for choosing highlights: their stored picture vectors against a few phrases
 * in the same space. Nothing is made anew but the phrases' own vectors.
 */

import type { Command, NodeId } from '@ein/client';
import { dot, unit } from '@archive/labels/classifier';
import { pictureVectorIds, readVectors } from '@archive/labels/label-model';
import type { Look } from '@archive/media/highlight-events';
import { pictureQuery } from '@media/pictures';

/** Pictures looked at in one run at most: each vector is read and parsed. */
const MAX_LOOKED_AT = 6000;
/** Phrases embedded at once. */
const PHRASES_AT_ONCE = 4;

const PHRASES = {
  joy: ['a photo of people smiling and laughing', 'a photo of people celebrating', 'a photo of children playing', 'a funny photo'],
  poor: ['a blurry photo', 'a dark underexposed photo', 'a photo of a document', 'a photo of a receipt', 'a photo of a computer screen', 'a photo of a parked car'],
  sad: ['a photo of a funeral', 'a photo of a coffin with flowers', 'a photo of a memorial service with a framed portrait and candles'],
  /** What a church, flowers and candles are of as well: a picture nearer to one of these is not sad. */
  festive: ['a photo of a wedding', 'a photo of a baptism', 'a photo of a christmas tree', 'a photo of a birthday party'],
};
type Group = keyof typeof PHRASES;

/**
 * The cosines each group counts between, 0 below the first and 1 above the second. A clear match of
 * this space is at 0.1 to 0.2.
 */
const JOY = [0.07, 0.13] as const;
const POOR = [0.09, 0.13] as const;
/** From this cosine a picture shows a sad occasion, when nothing festive is nearer. */
const SAD_FLOOR = 0.1;

const between = (value: number, [low, high]: readonly [number, number]): number => Math.min(1, Math.max(0, (value - low) / (high - low)));

/** What a picture with the unit `vector` shows, by the unit vectors of each group's phrases. */
const lookOf = (vector: Float32Array, phrases: Record<Group, Float32Array[]>): Look => {
  const best = (group: Group): number => Math.max(...phrases[group].map((phrase) => dot(vector, phrase)));
  const [joy, sad] = [best('joy'), best('sad')];
  return { vector, joy: between(joy, JOY), poor: between(best('poor'), POOR), sad: sad >= SAD_FLOOR && sad > best('festive') };
};

/** Every `step`th of `ids`, so that at most `MAX_LOOKED_AT` are left, spread over all of them. */
const thinned = (ids: NodeId[]): NodeId[] => {
  const step = Math.max(1, ids.length / MAX_LOOKED_AT);
  return Array.from({ length: Math.floor(ids.length / step) }, (_, i) => ids[Math.floor(i * step)]);
};

/**
 * What each of the files `ids` shows; one with no picture vector is absent. Throws when the phrases
 * cannot be embedded, as when the media service is away.
 */
export const lookAt = async (cmd: Command, ids: NodeId[]): Promise<Map<NodeId, Look>> => {
  if (ids.length === 0) return new Map();
  const asked = (Object.keys(PHRASES) as Group[]).flatMap((group) => PHRASES[group].map((phrase) => ({ group, phrase })));
  const phrases: Record<Group, Float32Array[]> = { joy: [], poor: [], sad: [], festive: [] };
  let type = '';
  for (let i = 0; i < asked.length; i += PHRASES_AT_ONCE) {
    await Promise.all(
      asked.slice(i, i + PHRASES_AT_ONCE).map(async ({ group, phrase }) => {
        const query = await pictureQuery(cmd, phrase);
        type = query.type;
        phrases[group].push(unit(JSON.parse(new TextDecoder().decode(query.bytes)) as number[]));
      }),
    );
  }

  const vectorIds = await pictureVectorIds(cmd, thinned(ids));
  const vectors = await readVectors(cmd, type, [...vectorIds.values()].flat());
  const looks = new Map<NodeId, Look>();
  for (const [file, own] of vectorIds) {
    const frames = own.flatMap((id) => vectors.get(id) ?? []);
    if (frames.length === 0) continue;
    // A video is what its keyframes show together.
    const sum = new Float64Array(frames[0].length);
    for (const frame of frames) for (let i = 0; i < sum.length; i++) sum[i] += frame[i];
    looks.set(file, lookOf(unit(sum), phrases));
  }
  return looks;
};
