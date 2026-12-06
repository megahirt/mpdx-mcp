export interface Page<N> {
  nodes: N[];
  totalCount?: number | null;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
}
export interface Paged<N> { nodes: N[]; totalCount: number | null; truncated: boolean }

export const DEFAULT_CAP = 500;

export async function paginateAll<N>(
  fetchPage: (after: string | null) => Promise<Page<N>>,
  cap: number = DEFAULT_CAP,
): Promise<Paged<N>> {
  const nodes: N[] = [];
  let after: string | null = null;
  let totalCount: number | null = null;
  for (;;) {
    const page: Page<N> = await fetchPage(after);
    totalCount = page.totalCount ?? totalCount;
    nodes.push(...page.nodes);
    if (nodes.length >= cap) {
      const truncated = nodes.length > cap || page.pageInfo.hasNextPage;
      return { nodes: nodes.slice(0, cap), totalCount, truncated };
    }
    if (!page.pageInfo.hasNextPage) return { nodes, totalCount, truncated: false };
    if (!page.pageInfo.endCursor) return { nodes, totalCount, truncated: true };
    after = page.pageInfo.endCursor;
  }
}
