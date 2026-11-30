import { describe, expect, it } from 'vitest';

import {
  AlbumQueryError,
  IN_CHUNK_SIZE,
  PAGE_SIZE,
  chunk,
  errorCode,
  fetchAllPages,
  fetchInChunks,
  sortByOccurredAt,
  type QueryResult,
} from './paging.ts';

/** 383 ids like the share "Für Familie" (29.11.2026). */
const IDS = Array.from({ length: 383 }, (_, index) => `0198${String(index).padStart(4, '0')}-0000-7000-8000-000000000000`);

describe('packets of 100', () => {
  it('383 ids → 4 packets (100, 100, 100, 83), order kept, nothing lost or doubled', () => {
    const packets = chunk(IDS);
    expect(IN_CHUNK_SIZE).toBe(100);
    expect(packets.map((packet) => packet.length)).toEqual([100, 100, 100, 83]);
    expect(packets.flat()).toEqual(IDS);
  });

  it('a packet stays far below a critical URL length', () => {
    for (const packet of chunk(IDS)) {
      // what PostgREST's in.(…) filter carries for one packet
      expect(`in.(${packet.join(',')})`.length).toBeLessThan(4000);
    }
    expect(`in.(${IDS.join(',')})`.length).toBeGreaterThan(14000); // the old single request
  });

  it('edge cases', () => {
    expect(chunk([])).toEqual([]);
    expect(chunk([1, 2, 3], 100)).toEqual([[1, 2, 3]]);
    expect(chunk(Array.from({ length: 200 }, (_, i) => i)).map((p) => p.length)).toEqual([100, 100]);
    expect(() => chunk([1], 0)).toThrow();
  });
});

describe('fetchInChunks', () => {
  it('asks once per packet and merges all rows', async () => {
    const asked: number[] = [];
    const rows = await fetchInChunks('photos', IDS, async (packet) => {
      asked.push(packet.length);
      return { data: packet.map((id) => ({ id })), error: null };
    });
    expect(asked).toEqual([100, 100, 100, 83]);
    expect(rows.map((row) => row.id)).toEqual(IDS);
  });

  it('an error in ONE packet is detected — no partial album', async () => {
    let call = 0;
    const run = fetchInChunks('photos', IDS, async (packet): Promise<QueryResult<{ id: string }>> => {
      call += 1;
      if (call === 3) return { data: null, error: { message: 'URI too long', code: '414' } };
      return { data: packet.map((id) => ({ id })), error: null };
    });
    await expect(run).rejects.toBeInstanceOf(AlbumQueryError);
    await expect(
      fetchInChunks('photos', IDS, async (): Promise<QueryResult<never>> => ({ data: null, error: { code: 'PGRST000' } })),
    ).rejects.toMatchObject({ step: 'photos', code: 'PGRST000' });
  });

  it('no ids → no request', async () => {
    let asked = false;
    expect(await fetchInChunks('photos', [], async () => { asked = true; return { data: [], error: null }; })).toEqual([]);
    expect(asked).toBe(false);
  });
});

describe('fetchAllPages (never cut at 1000 rows)', () => {
  const source = Array.from({ length: 2345 }, (_, i) => ({ n: i }));
  const fake = async (from: number, to: number) => ({ data: source.slice(from, to + 1), error: null });

  it('reads 2345 rows in 3 pages of ≤1000', async () => {
    const ranges: Array<[number, number]> = [];
    const rows = await fetchAllPages('share_photos', async (from, to) => {
      ranges.push([from, to]);
      return fake(from, to);
    });
    expect(PAGE_SIZE).toBe(1000);
    expect(rows).toHaveLength(2345);
    expect(ranges).toEqual([[0, 999], [1000, 1999], [2000, 2999]]);
  });

  it('383 rows → one request', async () => {
    let requests = 0;
    const rows = await fetchAllPages('share_photos', async (from, to) => {
      requests += 1;
      return { data: IDS.slice(from, to + 1), error: null };
    });
    expect(rows).toHaveLength(383);
    expect(requests).toBe(1);
  });

  it('exactly 1000 rows → asks once more and stops on the empty page', async () => {
    const thousand = source.slice(0, 1000);
    let requests = 0;
    const rows = await fetchAllPages('x', async (from, to) => {
      requests += 1;
      return { data: thousand.slice(from, to + 1), error: null };
    });
    expect(rows).toHaveLength(1000);
    expect(requests).toBe(2);
  });

  it('an error on any page throws', async () => {
    await expect(
      fetchAllPages('share_photos', async (from) =>
        from === 1000 ? { data: null, error: { message: 'timeout' } } : fake(from, from + 999)),
    ).rejects.toMatchObject({ step: 'share_photos', code: 'timeout' });
  });
});

describe('order after merging', () => {
  it('oldest first across packets, ties stable by id', () => {
    const rows = [
      { id: 'c', occurred_at: '2026-03-01T10:00:00Z' },
      { id: 'b', occurred_at: '2025-12-24T18:00:00Z' },
      { id: 'a', occurred_at: '2026-03-01T10:00:00Z' },
      { id: 'd', occurred_at: '2025-09-30T04:12:00+02:00' },
    ];
    expect(sortByOccurredAt(rows).map((row) => row.id)).toEqual(['d', 'b', 'a', 'c']);
  });

  it('merged packets come back in occurred_at order even if each packet is unordered', async () => {
    const photos = IDS.map((id, index) => ({ id, occurred_at: new Date(Date.UTC(2025, 8, 1) + ((index * 7919) % 383) * 86_400_000).toISOString() }));
    const merged = await fetchInChunks('photos', IDS, async (packet) => ({
      data: photos.filter((photo) => packet.includes(photo.id)).reverse(),
      error: null,
    }));
    const sorted = sortByOccurredAt(merged);
    expect(sorted).toHaveLength(383);
    for (let index = 1; index < sorted.length; index += 1) {
      expect(Date.parse(sorted[index].occurred_at)).toBeGreaterThanOrEqual(Date.parse(sorted[index - 1].occurred_at));
    }
  });
});

describe('logging stays clean', () => {
  it('error codes never carry URLs or tokens', () => {
    expect(errorCode({ code: 'PGRST301' })).toBe('PGRST301');
    const code = errorCode({ message: 'fetch failed https://x.supabase.co/rest/v1/photos?id=in.(…) eyJhbGciOiJIUzI1NiJ9.abc.def' });
    expect(code).not.toMatch(/https?:|eyJhbGci/);
    expect(errorCode(null)).toBe('unknown');
  });
});
