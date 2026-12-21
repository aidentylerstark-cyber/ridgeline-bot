import { serverAudit } from '../audit.js';
import { withGuild } from './connect.js';

// Also used by the retired reset and owner scripts. No apply mode.
await withGuild(async (guild) => {
  const { report } = await serverAudit(guild);
  console.log(report);
}, true);
