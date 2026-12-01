export function snowflake(value: unknown): value is string {
  return typeof value === "string" && /^[1-9]\d{0,19}$/.test(value)
    && BigInt(value) <= 0xffff_ffff_ffff_ffffn;
}

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

export function endpoint(value: unknown, schemes: readonly string[]): URL | null {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return schemes.includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash
      ? url : null;
  } catch {
    return null;
  }
}

export function fluxerConfig(env = process.env) {
  const api = endpoint(env.FLUXER_API_URL, ["https:", "http:"]);
  if (!api || /\/v1\/*$/.test(api.pathname))
    throw Error("FLUXER_API_URL must be the public API base URL from Fluxer instance discovery, without /v1");
  const apiURL = api.href.replace(/\/+$/, "");
  const app = endpoint(env.FLUXER_WEB_URL || api.origin, ["https:", "http:"]);
  if (!app || app.pathname !== "/") throw Error("FLUXER_WEB_URL must be the Fluxer client origin");
  const token = env.FLUXER_BOT_TOKEN;
  if (!token || !/^[!-~]{1,256}$/.test(token)) throw Error("FLUXER_BOT_TOKEN must contain the raw bot token");
  const guild = env.FLUXER_GUILD_ID;
  const channel = env.FLUXER_MARKET_CHANNEL_ID;
  if (!snowflake(guild)) throw Error("FLUXER_GUILD_ID must be the Fluxer community ID");
  if (!snowflake(channel)) throw Error("FLUXER_MARKET_CHANNEL_ID must be the Fluxer command channel ID");
  const nonceVersion = env.FLUXER_NONCE_VERIFIED_VERSION;
  if (nonceVersion && !/^\d+(?:\.\d+)+$/.test(nonceVersion))
    throw Error("FLUXER_NONCE_VERIFIED_VERSION must be a verified Fluxer server version");
  return {apiURL, webURL: app.origin, token, guild, channel, nonceVersion};
}

export type FluxerConfig = ReturnType<typeof fluxerConfig>;

export function dailyChannel(env = process.env): string {
  const channel = env.FLUXER_DAILY_CHANNEL_ID;
  if (!snowflake(channel)) throw Error("FLUXER_DAILY_CHANNEL_ID must be the Fluxer Daily channel ID when Daily is enabled");
  return channel;
}

export function chaseChannel(env = process.env): string | null {
  const channel = env.FLUXER_CHASE_CHANNEL_ID;
  if (!channel) return null;
  if (!snowflake(channel)) throw Error("FLUXER_CHASE_CHANNEL_ID must be the Fluxer Chase channel ID");
  return channel;
}

export function alertsChannel(env = process.env): string | null {
  const channel = env.FLUXER_ALERTS_CHANNEL_ID;
  if (!channel) return null;
  if (!snowflake(channel)) throw Error("FLUXER_ALERTS_CHANNEL_ID must be the Fluxer Alerts channel ID");
  return channel;
}
