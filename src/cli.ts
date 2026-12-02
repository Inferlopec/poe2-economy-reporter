import { VERSION } from "./version.js";

const usage = "Usage: --version | start | check | collect [--once] | market-status [--health | --clear-provider-block] | calibration-report [--days <N>]";

export async function main(
  args = process.argv.slice(2),
  output: (text: string) => void = console.log,
): Promise<void> {
  const command = args[0] ?? "start";
  if (command === "--version" && args.length === 1) {
    output(`poe2-economy-reporter ${VERSION}`);
    return;
  }
  if (command === "start" || command === "collect" || command === "market-status" || command === "calibration-report") {
    const { marketCommand } = await import("./market-data/command.js");
    await marketCommand(command, args.slice(1), output);
    return;
  }
  if (command === "check" && args.length === 1) {
    const { alertsChannel, chaseChannel, dailyChannel, fluxerConfig } = await import("./fluxer/config.js");
    const { loadMarketConfig } = await import("./market-data/config.js");
    const fluxer = fluxerConfig();
    const market = await loadMarketConfig();
    output(JSON.stringify({version: VERSION, status: "configuration_valid", guild: fluxer.guild,
      marketChannel: fluxer.channel, dailyChannel: market.daily.enabled ? dailyChannel() : null,
      chaseChannel: chaseChannel(), alertsChannel: market.alerts.enabled ? alertsChannel() : null,
      sources: market.sources.length}));
    return;
  }
  throw Error(usage);
}

if (process.argv[1]?.endsWith("/cli.js"))
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Command failed");
    process.exitCode = 1;
  });
