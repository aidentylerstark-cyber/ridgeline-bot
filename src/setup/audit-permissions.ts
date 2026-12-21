/** Read-only. Print candidate IDs for operator review without assigning or changing permissions. */
import { ChannelType, PermissionFlagsBits as V } from 'discord.js';
import { setting } from '../access.js';
import { LEADERSHIP_ROLES } from '../config.js';
import { diagnostics } from '../diagnostics.js';
import { listPartners } from '../partners.js';
import { categoryNameOf, slugOf } from '../rooms.js';
import { withGuild } from './connect.js';

await withGuild(async (guild) => {
  await Promise.all([guild.roles.fetch(), guild.channels.fetch(), guild.members.fetch()]);
  console.log('Read-only inventory. Verify all candidates before binding IDs.');
  for (const role of guild.roles.cache.values()) {
    if (role.permissions.has(V.Administrator) || [...LEADERSHIP_ROLES, 'Moderator', 'Pulsify Employee'].includes(role.name))
      console.log(setting(role.name) + '_ROLE_ID=' + role.id, role.permissions.toArray(), 'holders', [...role.members.keys()]);
  }
  const seen = new Set<string>();
  for (const c of guild.channels.cache.values()) {
    if (c.isThread() || c.type === ChannelType.GuildCategory) continue;
    if (c.parent && ['PARTNERS', 'PULSIFY MAIL', 'CLOSED MAIL'].includes(categoryNameOf(c.parent.name))) continue;
    const slug = slugOf(c.name);
    if (seen.has(slug)) console.warn('Duplicate channel slug', slug);
    seen.add(slug);
    console.log(setting(slug) + '_CHANNEL_ID=' + c.id, 'parent', c.parentId);
  }
  for (const p of listPartners(guild)) {
    const matches = guild.roles.cache.filter((r) => r.name === p.business && p.room.permissionOverwrites.cache.get(r.id)?.allow.has(V.ViewChannel));
    console.log('PARTNER_ROLE_' + p.room.id, 'candidates', [...matches.keys()]);
  }
  const issues = diagnostics(guild);
  console.log('Checks needing attention:', issues.length);
  for (const issue of issues) console.warn(issue);
}, true);
