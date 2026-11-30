import { object, snowflake } from "./config.js";
import { FluxerError, FluxerRest } from "./rest.js";

const viewChannel = 1n << 10n;
const readHistory = 1n << 16n;
const administrator = 1n << 3n;

function mask(value: unknown): bigint {
  if (typeof value !== "string" || !/^\d{1,20}$/.test(value) || BigInt(value) > 0xffff_ffff_ffff_ffffn)
    throw new FluxerError(null, "invalid_permission_response");
  return BigInt(value);
}

export async function canReadHistory(
  rest: FluxerRest, guildId: string, channelId: string, botId: string, signal: AbortSignal,
): Promise<boolean> {
  const [rawGuild, rawChannel, rawMember] = await Promise.all([
    rest.request("GET", `/guilds/${guildId}`, signal),
    rest.request("GET", `/channels/${channelId}`, signal, {channel: channelId}),
    rest.request("GET", `/guilds/${guildId}/members/${botId}`, signal),
  ]);
  const guild = object(rawGuild.data);
  const channel = object(rawChannel.data);
  const member = object(rawMember.data);
  if (guild.id !== guildId || channel.id !== channelId || channel.guild_id !== guildId ||
      (channel.type !== 0 && channel.type !== 5) || object(member.user).id !== botId ||
      !Array.isArray(member.roles) || !member.roles.every(snowflake) ||
      !Array.isArray(channel.permission_overwrites))
    return false;
  if (guild.owner_id === botId) return true;
  const memberRoles = new Set<string>(member.roles);
  let permissions: bigint;
  if (guild.permissions !== undefined) {
    permissions = mask(guild.permissions);
  } else {
    const roles = guild.roles ?? (await rest.request("GET", `/guilds/${guildId}/roles`, signal)).data;
    if (!Array.isArray(roles)) return false;
    const byId = new Map(roles.map((raw) => {
      const role = object(raw);
      return [role.id, role.permissions];
    }));
    permissions = mask(byId.get(guildId));
    for (const roleId of memberRoles) permissions |= mask(byId.get(roleId));
  }
  if (permissions & administrator) return true;

  const overwrites = channel.permission_overwrites.map(object);
  if (overwrites.some((entry) => !snowflake(entry.id) || (entry.type !== 0 && entry.type !== 1))) return false;
  const apply = (entries: Record<string, unknown>[]) => {
    let deny = 0n;
    let allow = 0n;
    for (const entry of entries) {
      deny |= mask(entry.deny);
      allow |= mask(entry.allow);
    }
    permissions = (permissions & ~deny) | allow;
  };
  apply(overwrites.filter((entry) => entry.type === 0 && entry.id === guildId));
  apply(overwrites.filter((entry) => entry.type === 0 && entry.id !== guildId && memberRoles.has(entry.id as string)));
  apply(overwrites.filter((entry) => entry.type === 1 && entry.id === botId));
  return (permissions & (viewChannel | readHistory)) === (viewChannel | readHistory);
}
