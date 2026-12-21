import { REST } from 'discord.js';
import { config, PULSIFY_GUILD_ID } from '../config.js';
import { checkFrontDesk } from './check-front-desk.js';

try {
  if (config.guildId !== PULSIFY_GUILD_ID) throw new Error('Verify the Pulsify server ID');
  await checkFrontDesk(new REST({ timeout: 15000 }).setToken(config.token), config.guildId);
  console.log('[Pulsify] Live public front desk and guide controls verified.');
} catch (error) {
  console.error('[Pulsify] Front desk check failed', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
}
