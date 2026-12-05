// WHOOP sign-in (OAuth 2.0 authorization code) and token handling.
//
// WHOOP rotates refresh tokens: each refresh returns a new refresh token and immediately
// invalidates the old access token. So new tokens are saved before anything uses them, and only
// one refresh runs at a time. Tokens and the client secret live in Obsidian's secret storage on
// this device, never in the vault, whose files travel through git.

import { Notice, requestUrl } from "obsidian";
import * as http from "http";
import type WhoopSyncPlugin from "./main";

export const AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
export const TOKEN_URL = "https://api.prod.whoop.com/oauth/oauth2/token";
export const SCOPES = ["offline", "read:recovery", "read:cycles", "read:sleep", "read:workout", "read:profile", "read:body_measurement"];

export const PROTOCOL_ACTION = "whoop-sync";
const LOCAL_PORT = 8765;
export const REDIRECTS = {
  obsidian: `obsidian://${PROTOCOL_ACTION}`,
  localhost: `http://localhost:${LOCAL_PORT}/callback`,
} as const;
export type RedirectMode = keyof typeof REDIRECTS;

const SECRET_TOKENS = "whoop-sync-tokens";
const SECRET_CLIENT = "whoop-sync-client-secret";
const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const EXPIRY_MARGIN_MS = 60_000;

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  scope: string | null;
}

export class AuthError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: string) {
    super(message);
  }
}

interface PendingSignIn {
  state: string;
  redirect: string;
  timer: number;
  servers: http.Server[];
}

function randomState(): string {
  // WHOOP requires a self-generated state to be exactly 8 characters.
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export class WhoopAuth {
  private refreshing: Promise<Tokens> | null = null;
  private pending: PendingSignIn | null = null;

  constructor(private readonly plugin: WhoopSyncPlugin) {}

  private get secrets() {
    return this.plugin.app.secretStorage;
  }

  // ---------- stored values ----------

  hasClientSecret(): boolean {
    return Boolean(this.secrets.getSecret(SECRET_CLIENT));
  }

  setClientSecret(value: string): void {
    this.secrets.setSecret(SECRET_CLIENT, value.trim());
  }

  getTokens(): Tokens | null {
    const raw = this.secrets.getSecret(SECRET_TOKENS);
    if (!raw) return null;
    try {
      const t = JSON.parse(raw);
      return t && typeof t.access_token === "string" && typeof t.refresh_token === "string" && typeof t.expires_at === "number" ? t : null;
    } catch {
      return null;
    }
  }

  private saveTokens(tokens: Tokens | null): void {
    this.secrets.setSecret(SECRET_TOKENS, tokens ? JSON.stringify(tokens) : "");
  }

  isSignedIn(): boolean {
    return this.getTokens() !== null;
  }

  signOut(): void {
    this.cancelSignIn();
    this.saveTokens(null);
  }

  private credentials(): { id: string; secret: string } {
    const id = this.plugin.settings.clientId.trim();
    const secret = this.secrets.getSecret(SECRET_CLIENT) ?? "";
    if (!id || !secret) throw new AuthError("Add your WHOOP client ID and client secret in the plugin settings first.");
    return { id, secret };
  }

  // ---------- sign-in ----------

  async signIn(): Promise<void> {
    const { id } = this.credentials();
    this.cancelSignIn();
    const mode = this.plugin.settings.redirect;
    const redirect = REDIRECTS[mode];
    const state = randomState();
    const servers = mode === "localhost" ? await this.listen() : [];
    this.pending = {
      state,
      redirect,
      servers,
      timer: window.setTimeout(() => {
        this.cancelSignIn();
        new Notice("WHOOP sign-in timed out. Start it again from the plugin settings.");
      }, SIGN_IN_TIMEOUT_MS),
    };
    const query = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: redirect, scope: SCOPES.join(" "), state });
    window.open(`${AUTH_URL}?${query.toString()}`);
    new Notice("Finish signing in to WHOOP in your browser.");
  }

  cancelSignIn(): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    window.clearTimeout(p.timer);
    for (const s of p.servers) {
      s.closeAllConnections?.();
      s.close();
    }
  }

  /** Handles obsidian://whoop-sync?code=…&state=… and the localhost callback. */
  async handleRedirect(params: Record<string, string | undefined>): Promise<void> {
    const p = this.pending;
    if (!p) {
      new Notice("Got a WHOOP sign-in link, but no sign-in was in progress. Start it again from the plugin settings.");
      return;
    }
    if (params.state !== p.state) {
      new Notice("Ignored a WHOOP sign-in link that didn't belong to this sign-in.");
      return;
    }
    this.cancelSignIn();
    if (params.error) {
      new Notice(`WHOOP sign-in failed: ${params.error_description || params.error}`);
      return;
    }
    if (!params.code) {
      new Notice("WHOOP sign-in failed: the link had no authorization code.");
      return;
    }
    try {
      const { id, secret } = this.credentials();
      const body = await this.tokenRequest({ grant_type: "authorization_code", code: params.code, redirect_uri: p.redirect, client_id: id, client_secret: secret });
      if (!body.refresh_token) throw new AuthError("WHOOP didn't return a refresh token. Check that the app allows the offline scope.");
      this.saveTokens(this.toTokens(body));
      new Notice("Signed in to WHOOP.");
      this.plugin.onSignedIn();
    } catch (e) {
      new Notice(`WHOOP sign-in failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private listen(): Promise<http.Server[]> {
    return new Promise((resolve, reject) => {
      const servers: http.Server[] = [];
      let listening = 0, failed = 0;
      const handler = (req: http.IncomingMessage, res: http.ServerResponse) => {
        const url = new URL(req.url ?? "/", REDIRECTS.localhost);
        if (url.pathname !== "/callback") {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", Connection: "close" });
        res.end('<p style="font-family:sans-serif">You can close this tab and go back to Obsidian.</p>');
        void this.handleRedirect(Object.fromEntries(url.searchParams));
      };
      const settle = () => {
        if (listening + failed < 2) return;
        if (listening > 0) resolve(servers.filter((s) => s.listening));
        else reject(new AuthError(`Couldn't listen on port ${LOCAL_PORT}. Is another program using it?`));
      };
      // Browsers may resolve "localhost" to IPv4 or IPv6, so listen on both.
      for (const host of ["127.0.0.1", "::1"]) {
        const s = http.createServer(handler);
        s.once("listening", () => { listening++; settle(); });
        s.once("error", () => { failed++; settle(); });
        s.listen(LOCAL_PORT, host);
        servers.push(s);
      }
    });
  }

  // ---------- tokens ----------

  async getAccessToken(): Promise<string> {
    const t = this.getTokens();
    if (!t) throw new AuthError("Not signed in to WHOOP on this device.");
    if (t.expires_at - EXPIRY_MARGIN_MS > Date.now()) return t.access_token;
    return (await this.refresh()).access_token;
  }

  /** Refreshes the tokens. Concurrent callers share one request, since a second would use a spent token. */
  refresh(): Promise<Tokens> {
    if (!this.refreshing) {
      this.refreshing = this.doRefresh().finally(() => {
        this.refreshing = null;
      });
    }
    return this.refreshing;
  }

  private async doRefresh(): Promise<Tokens> {
    const current = this.getTokens();
    if (!current) throw new AuthError("Not signed in to WHOOP on this device.");
    const { id, secret } = this.credentials();
    let body: Record<string, unknown>;
    try {
      body = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: current.refresh_token, client_id: id, client_secret: secret, scope: "offline" });
    } catch (e) {
      if (e instanceof AuthError && e.code === "invalid_client") {
        throw new AuthError("WHOOP rejected the client ID or secret. Check them in the plugin settings.");
      }
      if (e instanceof AuthError && (e.status === 400 || e.status === 401)) {
        this.saveTokens(null);
        throw new AuthError("WHOOP signed this device out. Sign in again from the plugin settings.");
      }
      throw e; // network trouble or a WHOOP outage: keep the tokens and try again next time
    }
    const next = this.toTokens(body, current.refresh_token);
    this.saveTokens(next); // save before use: the previous tokens are already dead
    return next;
  }

  private toTokens(body: Record<string, unknown>, previousRefresh?: string): Tokens {
    const expiresIn = typeof body.expires_in === "number" && body.expires_in > 0 ? body.expires_in : 3600;
    return {
      access_token: String(body.access_token),
      refresh_token: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : previousRefresh ?? "",
      expires_at: Date.now() + expiresIn * 1000,
      scope: typeof body.scope === "string" ? body.scope : null,
    };
  }

  private async tokenRequest(params: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await requestUrl({
      url: TOKEN_URL,
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: new URLSearchParams(params).toString(),
      throw: false,
    });
    let json: Record<string, unknown> | null = null;
    try {
      json = res.json;
    } catch {
      json = null;
    }
    if (res.status >= 200 && res.status < 300 && json && typeof json.access_token === "string") return json;
    const code = typeof json?.error === "string" ? json.error : undefined;
    const detail = typeof json?.error_description === "string" ? json.error_description : code ?? `HTTP ${res.status}`;
    throw new AuthError(detail, res.status, code);
  }
}
