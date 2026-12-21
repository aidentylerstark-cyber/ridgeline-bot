import { withGuild } from './connect.js';
import { installCommunity } from './community-rooms.js';
await withGuild(installCommunity);
