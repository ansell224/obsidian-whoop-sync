// WHOOP API v2 client: paging, rate limiting and retries.

import { requestUrl } from "obsidian";
import type { Raw } from "./model";
import type { Fetcher } from "./sync";
import type { WhoopAuth } from "./auth";

export const API_BASE = "https://api.prod.whoop.com/developer";
const MIN_GAP_MS = 700; // about 85 requests a minute, under WHOOP's default of 100
const PAGE_SIZE = "25"; // WHOOP's maximum
const MAX_PAGES = 1000;

export class ApiError extends Error {
  constructor(readonly status: number, path: string) {
    super(`WHOOP returned HTTP ${status} for ${path}.`);
  }
}

const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

function header(headers: Record<string, string>, name: string): string | undefined {
  const key = Object.keys(headers).find((k) => k.toLowerCase() === name);
  return key ? headers[key] : undefined;
}

export class WhoopClient implements Fetcher {
  private lastCall = 0;

  constructor(private readonly auth: WhoopAuth) {}

  private async throttle(): Promise<void> {
    const wait = this.lastCall + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    this.lastCall = Date.now();
  }

  private async request(path: string, query: Record<string, string | undefined> = {}): Promise<Raw | null> {
    const url = new URL(API_BASE + path);
    for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, v);
    let refreshed = false;
    let retries = 0;
    for (;;) {
      await this.throttle();
      const token = await this.auth.getAccessToken();
      const res = await requestUrl({ url: url.toString(), headers: { Authorization: `Bearer ${token}` }, throw: false });
      if (res.status === 200) {
        try {
          return res.json as Raw;
        } catch {
          throw new ApiError(res.status, path);
        }
      }
      if (res.status === 404) return null; // e.g. no body measurements recorded
      if (res.status === 401 && !refreshed) {
        refreshed = true;
        await this.auth.refresh();
        continue;
      }
      if ((res.status === 429 || res.status >= 500) && retries < 3) {
        retries++;
        const retryAfter = Number(header(res.headers, "retry-after"));
        await sleep(res.status === 429 ? (retryAfter > 0 ? retryAfter * 1000 : 60_000) : 5_000 * retries);
        continue;
      }
      throw new ApiError(res.status, path);
    }
  }

  get(path: string): Promise<Raw | null> {
    return this.request(path);
  }

  async collect(path: string, start: Date, end: Date): Promise<Raw[]> {
    const records: Raw[] = [];
    let nextToken: string | undefined;
    let pages = 0;
    do {
      const page = await this.request(path, { limit: PAGE_SIZE, start: start.toISOString(), end: end.toISOString(), nextToken });
      if (Array.isArray(page?.records)) records.push(...page.records);
      nextToken = typeof page?.next_token === "string" && page.next_token ? page.next_token : undefined;
    } while (nextToken && ++pages < MAX_PAGES);
    return records;
  }
}
