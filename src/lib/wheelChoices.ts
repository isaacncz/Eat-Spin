export const WHEEL_SIZE = 6;

export function shuffleOrder<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  // Even a two-place list should visibly change on every tap.
  if (result.length > 1 && result.every((item, i) => item === items[i])) {
    result.push(result.shift()!);
  }
  return result;
}

/** Keep a queue of IDs so removals and refreshed place details take effect immediately. */
export function drawWheel<T extends { id: string }>(pool: T[], queue: string[] = [], current: T[] = []) {
  const byId = new Map(pool.map(item => [item.id, item]));
  if (pool.length <= WHEEL_SIZE) {
    const ordered = current.length === pool.length && current.every(item => byId.has(item.id))
      ? current.map(item => byId.get(item.id)!) : pool;
    return { choices: shuffleOrder(ordered), queue: [] };
  }
  const pending = queue.filter(id => byId.has(id));
  const known = new Set(pending);
  const visible = new Set(current.map(item => item.id));
  const rest = pool.filter(item => !known.has(item.id));
  const ids = [...pending, ...shuffleOrder(rest.filter(item => !visible.has(item.id))).map(item => item.id),
    ...shuffleOrder(rest.filter(item => visible.has(item.id))).map(item => item.id)];
  return { choices: ids.slice(0, WHEEL_SIZE).map(id => byId.get(id)!), queue: ids.slice(WHEEL_SIZE) };
}
