import { Client, GatewayIntentBits, type Guild } from 'discord.js';
import { config } from '../config.js';

/** Log in, hand the guild to `task`, then disconnect. For one-off setup scripts. */
export async function withGuild(task: (guild: Guild) => Promise<void>, readOnly = false): Promise<void> {
  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers] });
  client.rest.on('rateLimited', (info) =>
    console.warn(`[Discord Bot] Rate limited on ${info.method} ${info.route}, waiting ${Math.ceil(info.retryAfter / 1000)}s`),
  );
  try {
    // Subscribe before logging in: "ready" can fire before login() resolves.
    const ready = new Promise<void>((resolve) => client.once('clientReady', () => resolve()));
    await client.login(config.token);
    await ready;
    const guild = await client.guilds.fetch(config.guildId);
    console.log(`[Discord Bot] Connected as ${client.user?.tag} to "${guild.name}"`);
    if (!readOnly && !process.argv.includes('--apply=' + guild.id)) {
      console.log('No changes made. Review npm run setup:permissions first. Apply this task with --apply=' + guild.id);
      return;
    }
    await task(guild);
  } catch (err) {
    console.error('[Discord Bot] Setup failed:', err instanceof Error ? err.name : 'unknown error');
    process.exitCode = 1;
  } finally {
    await client.destroy();
  }
}
