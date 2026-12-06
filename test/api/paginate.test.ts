import { test, expect } from 'vitest';
import { paginateAll } from '../../src/api/paginate.js';

function pages(total: number, size: number) {
  const calls: (string | null)[] = [];
  const fetchPage = async (after: string | null) => {
    calls.push(after);
    const start = after ? Number(after) : 0;
    const nodes = Array.from({ length: Math.min(size, total - start) }, (_, i) => start + i);
    const end = start + nodes.length;
    return { nodes, totalCount: total, pageInfo: { hasNextPage: end < total, endCursor: String(end) } };
  };
  return { fetchPage, calls };
}

test('follows endCursor across pages until hasNextPage false', async () => {
  const { fetchPage, calls } = pages(30, 10);
  const r = await paginateAll(fetchPage);
  expect(r).toEqual({ nodes: Array.from({ length: 30 }, (_, i) => i), totalCount: 30, truncated: false });
  expect(calls).toEqual([null, '10', '20']);
});

test('stops at cap and sets truncated', async () => {
  const r = await paginateAll(pages(1200, 100).fetchPage, 25);
  expect(r.nodes).toHaveLength(25);
  expect(r.truncated).toBe(true);
  expect(r.totalCount).toBe(1200);
});

test('default cap is 500', async () => {
  const r = await paginateAll(pages(1200, 100).fetchPage);
  expect(r.nodes).toHaveLength(500);
  expect(r.truncated).toBe(true);
});

test('totalCount null when API omits it', async () => {
  const r = await paginateAll(async () => ({ nodes: [1], pageInfo: { hasNextPage: false, endCursor: null } }));
  expect(r.totalCount).toBeNull();
});

test('hasNextPage with no endCursor is reported as truncated', async () => {
  const r = await paginateAll(async () => ({ nodes: [1, 2], totalCount: 10, pageInfo: { hasNextPage: true, endCursor: null } }));
  expect(r).toEqual({ nodes: [1, 2], totalCount: 10, truncated: true });
});
