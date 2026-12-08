// observers/ghostview.js
// Watches incoming statuses for every linked number. When ghost view is ON for that number:
//  - the status is NOT marked as read (no sock.readMessages call), so the poster never sees the view
//  - the number's own chat gets a "viewed silently" message right away
//  - about 1 hour before the status expires, the own chat gets a reminder

const STATUS_LIFETIME = 24 * 60 * 60 * 1000; // statuses last 24h
const WARN_BEFORE = 60 * 60 * 1000; // remind 1h before they disappear

const socks = new Map(); // sessionId -> current socket (reconnects replace it)
const timers = new Map(); // sessionId -> Map(statusId -> timeout)
const pending = new Map(); // sessionId -> [{ id, who, summary, postedAt }]
const seen = new Set();

function unwrap(message) {
  return (
    message?.ephemeralMessage?.message ||
    message?.viewOnceMessage?.message ||
    message?.viewOnceMessageV2?.message ||
    message
  );
}

// Returns null for things that are not real statuses (key exchange, deletes, reactions)
function describe(message) {
  const m = unwrap(message) || {};
  if (m.imageMessage) return `📷 Photo${m.imageMessage.caption ? `: ${m.imageMessage.caption}` : ''}`;
  if (m.videoMessage) return `🎥 Video${m.videoMessage.caption ? `: ${m.videoMessage.caption}` : ''}`;
  if (m.audioMessage) return '🎤 Voice status';
  if (m.extendedTextMessage?.text) return `📝 Text: ${m.extendedTextMessage.text}`;
  if (m.conversation) return `📝 Text: ${m.conversation}`;
  return null;
}

async function save(sessionId, updateSettings) {
  try {
    await updateSettings({ ghostViewPending: pending.get(sessionId) || [] }, sessionId);
  } catch {}
}

function schedule(sessionId, item, updateSettings) {
  const expiresAt = item.postedAt + STATUS_LIFETIME;
  const list = (pending.get(sessionId) || []).filter((p) => p.id !== item.id);

  if (Date.now() >= expiresAt) {
    pending.set(sessionId, list);
    return save(sessionId, updateSettings);
  }

  const delay = Math.max(expiresAt - WARN_BEFORE - Date.now(), 0);
  if (!timers.has(sessionId)) timers.set(sessionId, new Map());

  const t = setTimeout(async () => {
    const sock = socks.get(sessionId);
    try {
      if (sock?.user) {
        const me = sock.user.id.split(':')[0].split('@')[0] + '@s.whatsapp.net';
        await sock.sendMessage(me, {
          text: `⏳ *Ghost View reminder*\nThe status from ${item.who} that you viewed is about to disappear.\n${item.summary}`,
        });
      }
    } catch {}
    timers.get(sessionId)?.delete(item.id);
    pending.set(sessionId, (pending.get(sessionId) || []).filter((p) => p.id !== item.id));
    save(sessionId, updateSettings);
  }, delay);

  clearTimeout(timers.get(sessionId).get(item.id));
  timers.get(sessionId).set(item.id, t);
}

export function attach(sock, sessionId, { baileys, getSettings, updateSettings }) {
  socks.set(sessionId, sock);

  // A reconnect attaches again: drop old timers and rebuild them from the saved list
  for (const t of timers.get(sessionId)?.values() || []) clearTimeout(t);
  timers.set(sessionId, new Map());
  const saved = Array.isArray(getSettings(sessionId).ghostViewPending)
    ? getSettings(sessionId).ghostViewPending
    : [];
  pending.set(sessionId, []);
  for (const item of saved) {
    pending.get(sessionId).push(item);
    schedule(sessionId, item, updateSettings);
  }
  pending.set(sessionId, pending.get(sessionId).filter((p) => Date.now() < p.postedAt + STATUS_LIFETIME));

  sock.ev.on('messages.upsert', async ({ messages }) => {
    if (!getSettings(sessionId).ghostView) return;

    for (const msg of messages) {
      try {
        if (msg.key?.remoteJid !== 'status@broadcast') continue;
        if (msg.key.fromMe || !msg.message) continue;

        const poster = msg.key.participantAlt || msg.key.participant;
        if (!poster) continue;

        const summary = describe(msg.message);
        if (!summary) continue;

        const dedupe = `${sessionId}:${msg.key.id}`;
        if (seen.has(dedupe)) continue;
        seen.add(dedupe);
        if (seen.size > 5000) seen.clear();

        // NOTE: sock.readMessages() is deliberately NOT called, so no read receipt is sent.

        const rawNumber = poster.split('@')[0].split(':')[0];
        const hidden = poster.endsWith('@lid');
        const who = `${msg.pushName || 'Unknown'}${hidden ? '' : ` (+${rawNumber})`}`;
        const postedAt = (Number(msg.messageTimestamp) || Math.floor(Date.now() / 1000)) * 1000;

        if (Date.now() >= postedAt + STATUS_LIFETIME) continue;

        const me = baileys.jidNormalizedUser(sock.user.id);
        await sock.sendMessage(me, {
          text: `👻 *Ghost View*\nStatus from ${who} was viewed silently.\n${summary}`,
        });

        const item = { id: msg.key.id, who, summary, postedAt };
        if (!pending.has(sessionId)) pending.set(sessionId, []);
        pending.get(sessionId).push(item);
        schedule(sessionId, item, updateSettings);
        await save(sessionId, updateSettings);
      } catch (err) {
        console.error(`[${sessionId}] ghostview error:`, err.message);
      }
    }
  });
}
