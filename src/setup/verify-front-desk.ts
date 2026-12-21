import { REST } from 'discord.js';
import { config, PULSIFY_GUILD_ID } from '../config.js';
import { liveGuideStatus } from './check-front-desk.js';

if (config.guildId !== PULSIFY_GUILD_ID) throw new Error('Verify the Pulsify server ID');
const result = await liveGuideStatus(new REST({ timeout: 15000 }).setToken(config.token), config.guildId);
console.log('[Pulsify]', result.text);
if (!result.ok) process.exitCode = 1;
