import { GuildFeature } from 'discord.js';
import { BANNER_PATH } from '../assets.js';
import { withGuild } from './connect.js';

await withGuild(async (guild) => {
  if (!guild.features.includes(GuildFeature.Banner)) {
    console.log('Server banners are unavailable on this guild. The skyline still appears in the welcome panel.');
    return;
  }
  await guild.setBanner(BANNER_PATH, 'Install the Pulsify skyline banner');
  console.log('Pulsify server banner installed.');
});
