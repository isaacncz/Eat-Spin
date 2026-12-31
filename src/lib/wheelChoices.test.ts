import { expect, it } from 'vitest';
import { drawWheel, shuffleOrder, WHEEL_SIZE } from './wheelChoices';

const pool = Array.from({ length: 25 }, (_, i) => ({ id: String(i) }));

it('cycles through every option before repeating and never duplicates within a wheel', () => {
  for (let size = 2; size <= pool.length; size++) {
    const places = pool.slice(0, size);
    let draw = drawWheel(places);
    const seen = [...draw.choices];
    while (seen.length < size) {
      const next = drawWheel(places, draw.queue, draw.choices);
      expect(new Set(next.choices).size).toBe(WHEEL_SIZE);
      expect(next.choices.filter(item => !draw.choices.includes(item))).toHaveLength(Math.min(size - WHEEL_SIZE, WHEEL_SIZE));
      seen.push(...next.choices);
      draw = next;
    }
    expect(new Set(seen.slice(0, size))).toEqual(new Set(places));
  }
});

it('changes a two-place list without mutating the source or losing IDs', () => {
  const pair = pool.slice(0, 2);
  expect(shuffleOrder(pair)).toEqual([pool[1], pool[0]]);
  expect(drawWheel(pair, [], pair).choices).toEqual([pool[1], pool[0]]);
  expect(pair).toEqual(pool.slice(0, 2));
});

it('skips removed places and uses refreshed objects for the next draw', () => {
  const first = drawWheel(pool);
  const updated = pool.filter(item => item.id !== first.queue[0]).map(item => ({ ...item, fresh: true }));
  const next = drawWheel(updated, first.queue);
  expect(next.choices.every(item => updated.includes(item))).toBe(true);
});
