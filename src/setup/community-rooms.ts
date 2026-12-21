import { type Guild, ChannelType, MediaGalleryBuilder, PermissionFlagsBits as V } from 'discord.js';
import { BANNER_URL, bannerFile } from '../assets.js';
import { feeds } from '../feeds.js';
import { findCategory, findRoom, roomLabel, slugOf } from '../rooms.js';
import { save } from '../state.js';

import { guide } from '../community.js';

export async function installCommunity(guild: Guild) {
  await guild.channels.fetch();
  const floor = findCategory(guild, 'THE FLOOR');
  if (!floor) throw new Error('Missing THE FLOOR');
  const front = findCategory(guild, 'FRONT DESK');
  if (!front) throw new Error('Missing FRONT DESK');
  for (const [name, topic] of Object.entries({ ...feeds, 'start-here': 'Your quick guide to Pulsify. Choose a button for private help.' })) {
    const category = name === 'start-here' ? front : floor;
    let room = findRoom(guild, name);
    if (!room) {
      if (process.env[name.toUpperCase().replaceAll('-', '_') + '_CHANNEL_ID']?.trim()) throw new Error('Missing configured room ' + name);
      if (guild.channels.cache.some((c) => slugOf(c.name) === name)) throw new Error('Ambiguous room ' + name);
      room = await guild.channels.create({
        name: roomLabel(name),
        topic,
        type: ChannelType.GuildText,
        parent: category.id,
        permissionOverwrites: [
          {
            id: guild.id,
            allow: [V.ViewChannel, V.ReadMessageHistory],
            deny: [V.SendMessages, V.CreatePublicThreads, V.CreatePrivateThreads, V.SendMessagesInThreads],
          },
          { id: guild.client.user.id, allow: [V.ViewChannel, V.ReadMessageHistory, V.SendMessages, V.EmbedLinks, V.AttachFiles, V.PinMessages] },
        ],
      });
    }
    if (room.type !== ChannelType.GuildText || room.parentId !== category.id || !room.permissionsFor(guild.roles.everyone).has(V.ViewChannel))
      throw new Error('Review the location and access of ' + name);
    if (name === 'start-here') {
      const pins = await room.messages.fetchPins();
      const current = pins.items.find(
        (p) => p.message.author.id === guild.client.user.id && JSON.stringify(p.message.components).includes('guide:topics'),
      );
      const panel = guide(guild);
      if (room.permissionsFor(guild.client.user)?.has(V.AttachFiles)) {
        panel.components.unshift(
          new MediaGalleryBuilder().addItems((item) => item.setURL(BANNER_URL).setDescription('Pulsify · The Sound of Los Santos')),
        );
        panel.files = [bannerFile()];
      }
      if (current) await current.message.edit({ components: panel.components, files: panel.files, attachments: [] });
      else await (await room.send(panel)).pin();
    } else save('feedRoom:' + name, room.id);
    console.log(name.toUpperCase().replaceAll('-', '_') + '_CHANNEL_ID=' + room.id);
  }
}
