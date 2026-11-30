/**
 * album/paging — the pure helpers behind the album's database and storage
 * reads (fix 2026-11-30). No Deno or npm import, so Vitest runs it
 * (paging.test.ts); index.ts wires it to supabase-js.
 *
 * WHY (Fehler 29.11.2026): the share "Für Familie" holds 383 photos, and
 * buildPhotoList asked PostgREST for all of them with ONE `.in('id', ids)`.
 * 383 UUIDs are ~15,000 characters in a single GET URL — too long; the
 * request died before PostgREST (nothing in edge_logs), the error was never
 * looked at, and guests saw "0 Fotos". Two rules follow, for every read here:
 *  1. Never put an unbounded id list into one request: packets of 100
 *     (`IN_CHUNK_SIZE`, ~3,700 characters of ids — far below any URL limit).
 *  2. Never ignore `error`: a failed read throws `AlbumQueryError`, and the
 *     caller answers `status: 'error'` instead of a silently empty album.
 * Lists that are not driven by ids (share_photos, relatives) are read page
 * by page with `.range()`, so PostgREST's 1000-row cap can never cut them.
 */

/** Ids per `.in()` request and keys per createSignedUrls call. */
export const IN_CHUNK_SIZE = 100;
/** Rows per `.range()` page — PostgREST's default max-rows is 1000. */
export const PAGE_SIZE = 1000;

/** What supabase-js hands back: data or error. */
export type QueryResult<T> = { data: T[] | null; error: { message?: string; code?: string } | null };

/** A read the album cannot do without. `step` and `code` are safe to log; nothing else is kept. */
export class AlbumQueryError extends Error {
  readonly step: string;
  readonly code: string;
  constructor(step: string, code: string) {
    super(`album: ${step} fehlgeschlagen (${code})`);
    this.name = 'AlbumQueryError';
    this.step = step;
    this.code = code;
  }
}

/** Error code safe for the logs: PostgREST/Storage code if any, else a short sanitized message. */
export function errorCode(error: { message?: string; code?: string } | null | undefined): string {
  if (!error) return 'unknown';
  if (error.code) return String(error.code).slice(0, 40);
  return String(error.message ?? 'unknown')
    .replace(/https?:\/\/\S+/g, '<url>')
    .replace(/eyJ[A-Za-z0-9._-]{10,}/g, '<token>')
    .slice(0, 80);
}

/** Splits `items` into consecutive packets of at most `size`, order kept. */
export function chunk<T>(items: readonly T[], size: number = IN_CHUNK_SIZE): T[][] {
  if (!Number.isInteger(size) || size <= 0) throw new Error('chunk: size must be a positive integer');
  const packets: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    packets.push(items.slice(start, start + size));
  }
  return packets;
}

/**
 * Runs `fetchPacket` for every packet of `ids`, one after another, and
 * concatenates the rows. Throws `AlbumQueryError` on the FIRST failed packet
 * — a partial album would look complete to a guest, so it is not returned.
 */
export async function fetchInChunks<Id, Row>(
  step: string,
  ids: readonly Id[],
  fetchPacket: (packet: Id[]) => PromiseLike<QueryResult<Row>>,
  size: number = IN_CHUNK_SIZE,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (const packet of chunk(ids, size)) {
    const { data, error } = await fetchPacket(packet);
    if (error) throw new AlbumQueryError(step, errorCode(error));
    rows.push(...(data ?? []));
  }
  return rows;
}

/**
 * Reads a list page by page (`fetchPage(from, to)` = `.range(from, to)`,
 * both inclusive) until a page comes back shorter than `pageSize`.
 */
export async function fetchAllPages<Row>(
  step: string,
  fetchPage: (from: number, to: number) => PromiseLike<QueryResult<Row>>,
  pageSize: number = PAGE_SIZE,
): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await fetchPage(from, from + pageSize - 1);
    if (error) throw new AlbumQueryError(step, errorCode(error));
    const page = data ?? [];
    rows.push(...page);
    if (page.length < pageSize) return rows;
  }
}

/**
 * Oldest first, as the single query used to return them
 * (`.order('occurred_at', { ascending: true })`). Packets come back in packet
 * order, so the merged list must be sorted again. Ties by id, so the order is
 * the same on every request.
 */
export function sortByOccurredAt<Row extends { occurred_at: string; id: string }>(rows: readonly Row[]): Row[] {
  return [...rows].sort((a, b) => {
    const byTime = Date.parse(a.occurred_at) - Date.parse(b.occurred_at);
    if (byTime !== 0 && Number.isFinite(byTime)) return byTime;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}
