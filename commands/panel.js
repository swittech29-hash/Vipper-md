// Pterodactyl panel commands (owner only).
// Needs PTERODACTYL_URL and PTERODACTYL_KEY (Application API key).
const base = () => (process.env.PTERODACTYL_URL || '').replace(/\/+$/, '');

async function api(path) {
  const res = await fetch(`${base()}/api/application${path}`, {
    headers: {
      Authorization: `Bearer ${process.env.PTERODACTYL_KEY}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`Panel replied ${res.status}`);
  return res.json();
}

export default {
  name: 'panel',
  aliases: ['ptero'],
  owner: true,
  async run({ args, reply }) {
    if (!process.env.PTERODACTYL_URL || !process.env.PTERODACTYL_KEY) {
      return reply('❌ Set PTERODACTYL_URL and PTERODACTYL_KEY first.');
    }
    const sub = (args[0] || '').toLowerCase();
    try {
      if (sub === 'servers') {
        const { data } = await api('/servers?per_page=50');
        if (!data.length) return reply('No servers found.');
        return reply(
          '🖥️ *Servers*\n\n' +
            data.map((s) => `• ${s.attributes.name} (#${s.attributes.id})`).join('\n')
        );
      }
      if (sub === 'users') {
        const { data } = await api('/users?per_page=50');
        if (!data.length) return reply('No users found.');
        return reply(
          '👥 *Panel users*\n\n' +
            data.map((u) => `• ${u.attributes.username} (#${u.attributes.id})`).join('\n')
        );
      }
      return reply('Usage:\n.panel servers\n.panel users');
    } catch (err) {
      return reply(`❌ ${err.message}`);
    }
  },
};
