export interface Env {
  ASSETS: Fetcher;
  ACCESS_TEAM_DOMAIN: string;
  BROWSER_AUD: string;
  MACHINE_AUD: string;
  OWNER_EMAIL: string;
  CANONICAL_ORIGIN: string;
  ORIGIN_BASE_URL: string;
  ORIGIN_ACCESS_CLIENT_ID: string;
  ORIGIN_ACCESS_CLIENT_SECRET: string;
  GATEWAY_SECRET: string;
  VERSION: string;
}

export type AccessIdentity = "owner" | "agent";
