import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import pino from 'pino';
import express from 'express';
import { fileURLToPath, pathToFileURL } from 'url';
import * as baileysNs from '@whiskeysockets/baileys';

import config from './config.js';
import { supabase, saveUser } from './lib/db.js';
import { loadSettings, getSettings, updateSettings, resetSettings, allowed, matchPrefix, runWithSession } from './lib/settings.js';
import { onConnected, onDisconnected, resetWelcome } from './lib/welcome.js';
import { attachFeatures } from './lib/features.js';
import { attachMessageStore, getStoredMessage, clearMessageStore } from './lib/messageStore.js';
import { useSupabaseAuthState } from './lib/supabaseAuth.js';
import { followChannel } from './lib/channel.js';
import { page as renderPage, notice, pairBody, qrBody, restoreBody, configurePortal } from './lib/portal.js';
import { homeBody, payBody, renewBody, stkBody } from './lib/billingPages.js';
import { courtneyOn } from './lib/courtney.js';
import { startStk, getStk } from './lib/stk.js';
import { credsToCode, decodeCode, seedCreds } from './lib/restore.js';
import { loginPage, dashboardPage } from './lib/admin.js';
import { protectSocket, commandGate } from './lib/antiban.js';
import { paymentsOn, PAY_URL, checkPayment, prowlpayWebhook } from './lib/payments.js';
import { loadSubscriptions, getSub, isFreeNumber, fmtDate } from './lib/subscriptions.js';
import { initBilling, isBlocked, flushNotes, renewNumber } from './lib/billing.js';

// Works with both Baileys 6.x (CommonJS) and 7.x (ESM)
const baileys =
  baileysNs.default && typeof baileysNs.default === 'object'
    ? baileysNs.default
    : baileysNs;
const makeWASocket =
  typeof baileys.default === 'function' ? baileys.default : baileys.makeWASocket;
const {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} = baileys;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 20);

// ---------- Load commands (a broken file no longer stops startup) ----------
const commands = new Map();
const lookup = new Map();
const commandsDir = path.join(__dirname, 'commands');

for (const file of fs.readdirSync(commandsDir).filter((f) => f.endsWith('.js'))) {
  try {
    const mod = await import(pathToFileURL(path.join(commandsDir, file)).href);
    const list = Array.isArray(mod.default) ? mod.default : [mod.default];
    for (const cmd of list) {
      commands.set(cmd.name, cmd);
      lookup.set(cmd.name, cmd);
      for (const alias of cmd.aliases || []) lookup.set(alias, cmd);
    }
  } catch (err) {
    console.error(`Could not load command file ${file}:`, err.message);
  }
}

console.log(`Loaded ${commands.size} command(s): ${[...commands.keys()].join(', ')}`);

// ---------- Load observers (helpers that watch incoming messages) ----------
// Any file in the "observers" folder that exports attach(sock, sessionId, tools)
// is plugged into every linked number automatically.
const observers = [];
const observersDir = path.join(__dirname, 'observers');
if (fs.existsSync(observersDir)) {
  for (const file of fs.readdirSync(observersDir).filter((f) => f.endsWith('.js'))) {
    try {
      const mod = await import(pathToFileURL(path.join(observersDir, file)).href);
      if (typeof mod.attach === 'function') observers.push({ name: file, attach: mod.attach });
    } catch (err) {
      console.error(`Could not load observer ${file}:`, err.message);
    }
  }
}
console.log(`Loaded ${observers.length} observer(s): ${observers.map((o) => o.name).join(', ') || 'none'}`);

function getText(msg) {
  const m =
    msg.message?.ephemeralMessage?.message ||
    msg.message?.viewOnceMessage?.message ||
    msg.message?.documentWithCaptionMessage?.message ||
    msg.message;
  if (!m) return '';
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.videoMessage?.caption ||
    ''
  );
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Emojis the bot reacts with when it runs a command (one is picked at random each time)
const COMMAND_REACTIONS = ['👍', '❤️', '🔥', '😂', '😮', '🙏', '👏', '💯', '✅', '⚡', '🎉', '😎', '🚀', '✨'];
const randomReaction = () => COMMAND_REACTIONS[Math.floor(Math.random() * COMMAND_REACTIONS.length)];

let cachedVersion = null;
async function getVersion() {
  if (cachedVersion) return cachedVersion;
  try {
    const { version, error } = await fetchLatestBaileysVersion();
    if (!error) cachedVersion = version;
    return version;
  } catch {
    return undefined;
  }
}

// Short, readable session ID for each linked number, like K7M2-Q9XA-4TBH.
// Letters that look alike (0/O, 1/I) are left out.
// IMPORTANT: this ID is a RESTORE KEY. Whoever has it can move the linked device
// to another bot (see /restore below), so treat it like a password.
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function makeSessionCode() {
  for (;;) {
    let c = '';
    for (const b of crypto.randomBytes(12)) c += CODE_CHARS[b % CODE_CHARS.length];
    const code = `${c.slice(0, 4)}-${c.slice(4, 8)}-${c.slice(8)}`;
    const taken = [...sessions.keys()].some((k) => getSettings(k).sessionCode === code);
    if (!taken) return code;
  }
}

// ---------- Sessions: one entry per linked phone number ----------
// id (phone number digits, or "main" for your old session) -> {
//   id, sock, auth, isOnline, canPair, gen, timer
//   (expired: true while the plan has ended and the bot is stopped)
// }
const sessions = new Map();

function makeAuth(id) {
  return supabase
    ? useSupabaseAuthState(baileys, id)
    : useMultiFileAuthState(path.join(config.sessionDir, id));
}

async function listSavedSessions() {
  if (supabase) {
    const { data, error } = await supabase
      .from('auth_state')
      .select('id')
      .like('id', '%:creds');
    if (error) {
      console.error('Could not list saved sessions:', error.message);
      return [];
    }
    return data.map((r) => r.id.slice(0, -':creds'.length));
  }
  if (!fs.existsSync(config.sessionDir)) return [];
  return fs
    .readdirSync(config.sessionDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

function scheduleReconnect(sess, delay = 3000) {
  if (sess.timer) return;
  // Wait longer after each failed try (3s, 6s, 12s ... up to 5 min).
  // Reconnecting in a tight loop looks robotic to WhatsApp.
  const wait = Math.min(delay * 2 ** (sess.retries || 0), 5 * 60 * 1000);
  sess.retries = (sess.retries || 0) + 1;
  sess.timer = setTimeout(() => {
    sess.timer = null;
    startSession(sess.id).catch((err) => {
      console.error(`[${sess.id}] start failed, retrying in 5s:`, err.message);
      scheduleReconnect(sess, 5000);
    });
  }, wait);
}

async function wipeAuth(sess) {
  try {
    const auth = sess.auth || (supabase ? await makeAuth(sess.id) : null);
    if (typeof auth?.clear === 'function') {
      await auth.clear();
    } else if (!supabase) {
      await fs.promises.rm(path.join(config.sessionDir, sess.id), {
        recursive: true,
        force: true,
      });
    }
  } catch (err) {
    console.error(`[${sess.id}] could not clear session:`, err.message);
  }
}

// Erases everything stored for a number: login, settings and saved messages.
// Used when the number is unlinked, so the next pairing starts completely fresh.
// (Its plan and its free-trial record are kept, so unlinking never gives a second free trial.)
async function eraseSession(sess) {
  if (sess.timer) {
    clearTimeout(sess.timer);
    sess.timer = null;
  }
  sess.gen++; // anything the old socket still reports is ignored
  onDisconnected(sess.id);
  await wipeAuth(sess);
  await resetSettings(sess.id);
  clearMessageStore(sess.id);
  sessions.delete(sess.id);
}

async function startSession(id) {
  let sess = sessions.get(id);
  if (!sess) {
    sess = { id, sock: null, auth: null, isOnline: false, canPair: false, gen: 0, timer: null };
    sessions.set(id, sess);
  }

  // Plan ended: stay off until it is renewed (this also stops the automatic reconnects)
  if (isBlocked(id)) {
    sess.expired = true;
    sess.isOnline = false;
    console.log(`[${id}] plan ended, not starting. Waiting for renewal.`);
    return sess;
  }

  const myGen = ++sess.gen;
  const auth = await makeAuth(id);
  const { state, saveCreds } = auth;
  const version = await getVersion();
  await loadSettings(config, id);

  if (myGen !== sess.gen) return sess;

  sess.auth = auth;
  sess.canPair = false;

  // WhatsApp does not send view once photos and videos to "web" devices (the bot only gets
  // an empty placeholder). Once a number is linked, it connects as an Android device so they
  // arrive. While linking it stays a web device, because pairing codes break on Android.
  // Set DEVICE_IDENTITY=web on your host to switch this off.
  const canBeAndroid = typeof Browsers.android === 'function';
  const asAndroid = !!state.creds.registered && canBeAndroid && process.env.DEVICE_IDENTITY !== 'web';
  if (state.creds.registered && !canBeAndroid) {
    console.warn(`[${id}] this Baileys version has no Android identity, so view once messages cannot be received. Update @whiskeysockets/baileys to 7.0.0-rc.14 or newer.`);
  }

  const s = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    browser: asAndroid ? Browsers.android('13') : Browsers.ubuntu('Chrome'),
    getMessage: async (key) => getStoredMessage(id, key),
    printQRInTerminal: false,
    qrTimeout: 120000,
    markOnlineOnConnect: !getSettings(id).ghost,
  });
  console.log(`[${id}] connecting as ${asAndroid ? 'an Android' : 'a web'} device`);

  sess.sock = s;
  attachMessageStore(s, id, baileys);
  // Direct send, kept BEFORE the throttle is attached. Used for the session ID messages
  // sent to the number's own chat, and for the quick emoji reaction to a command,
  // so neither is slowed down by the throttle.
  const rawSend = s.sendMessage.bind(s);
  // Every message this number sends now goes through the throttle (delays, limits)
  protectSocket(s, id, { isGhost: () => !!getSettings(id).ghost });
  attachFeatures(s, id);
  for (const o of observers) {
    try {
      o.attach(s, id, { baileys, getSettings, updateSettings, logger: pino({ level: 'silent' }) });
    } catch (err) {
      console.error(`[${id}] observer ${o.name} failed to start:`, err.message);
    }
  }

  s.ev.on('creds.update', saveCreds);

  s.ev.on('connection.update', async ({ connection, lastDisconnect, qr }) => {
    if (myGen !== sess.gen) return;

    if (qr) {
      sess.canPair = true;
      sess.qr = qr; // the pairing page shows this when someone picks "Scan QR"
    }

    if (connection === 'open') {
      const openedAt = Date.now();
      sess.qr = null;
      sess.retries = 0; // it connected, so the next reconnect starts from the short delay again

      // Linked by QR, but scanned with a different number than the one typed:
      // undo it, so each number is stored under its own name.
      const jid = String(s.user?.id || '');
      const realNumber = jid.split(':')[0].split('@')[0];
      if (sess.viaQr && jid.endsWith('@s.whatsapp.net') && realNumber && realNumber !== id) {
        console.log(`[${id}] scanned with ${realNumber} instead. Unlinking.`);
        await s.logout().catch(() => {});
        return;
      }

      // Save the new session ID and the "waiting for activation" flag in ONE write
      // (two separate writes meant two waits on the database).
      const patch = {};
      const haveCode = getSettings(id).sessionCode;
      if (!haveCode || haveCode.length < 14) patch.sessionCode = makeSessionCode();

      // A number that was just linked through the website must be activated first.
      // Its session ID is sent to its own WhatsApp chat, and the bot stays
      // disconnected until that ID is pasted on the website.
      if (sess.freshLink) {
        sess.freshLink = false;
        patch.pendingActivation = true;
        // A brand-new link always gets a new ID message, even if one was sent to this
        // number before (the "already sent" flag used to stay on forever)
        patch.idSent = false;
      }
      if (Object.keys(patch).length) {
        try {
          await updateSettings(patch, id);
        } catch (e) {
          console.error(`[${id}] could not save the session settings:`, e.message);
        }
      }
      console.log(
        `[${id}] connection open. pendingActivation=${!!getSettings(id).pendingActivation} idSent=${!!getSettings(id).idSent} hasCode=${!!getSettings(id).sessionCode}`
      );

      if (getSettings(id).pendingActivation) {
        let sent = !!getSettings(id).idSent;
        let flagsSaved = Promise.resolve();
        if (!sent) {
          try {
            const site = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || '';
            const me = baileys.jidNormalizedUser(s.user.id);
            await rawSend(me, {
              text:
                '🔑 *Your session ID is in the next message.*\n\n' +
                'The bot is NOT running yet. Press and hold the next message, tap *Copy*, ' +
                `then open the pairing website${site ? ` (${site})` : ''} and paste it in the *Session ID* box.\n\n` +
                'Keep it private: anyone who has this ID can control this number through the bot.',
            });
            // On its own, so "Copy" gives just the ID and nothing else
            await rawSend(me, { text: getSettings(id).sessionCode });
            // Saved while the messages finish going out, instead of making them wait for it
            flagsSaved = Promise.resolve(updateSettings({ idSent: true, restoreCodeSent: true }, id)).catch(() => {});
            sent = true;
            console.log(`[${id}] session ID sent ${Date.now() - openedAt} ms after the connection opened.`);
          } catch (e) {
            console.error(`[${id}] could not send the session ID:`, e.message);
          }
        }
        if (sent) {
          sess.pending = true;
          sess.isOnline = false;
          console.log(`[${id}] linked. Waiting for its session ID to be pasted on the website.`);
          sess.gen++; // this socket's later events are ignored
          await Promise.all([flagsSaved, sleep(1500)]); // let the messages finish sending
          try {
            s.end(undefined);
          } catch {}
          return;
        }
        // The ID could not be delivered: do not leave the number stuck, run it normally
        await updateSettings({ pendingActivation: false }, id);
      }

      // Give it a portable session code too, and send it ONCE, privately, in
      // its own WhatsApp chat. This code is as sensitive as a password.
      if (!getSettings(id).restoreCodeSent) {
        try {
          const restoreCode = credsToCode(baileys, state.creds);
          await updateSettings({ restoreCodeSent: true }, id);
          await s.sendMessage(baileys.jidNormalizedUser(s.user.id), {
            text:
              '🔐 *Session code* (keep this private, do not share it)\n\n' +
              'Anyone who has this code can control this WhatsApp number through the bot. ' +
              'Save it somewhere safe. Use it to restore this session on another deployment, ' +
              'without scanning or pairing again.\n\n' +
              restoreCode,
          });
        } catch (e) {
          console.error(`[${id}] could not send session code:`, e.message);
        }
      }

      sess.isOnline = true;
      sess.onlineSince = Date.now();
      sess.retries = 0; // connected fine, so reset the reconnect delay
      sess.canPair = false;
      console.log(`✅ [${id}] ${config.botName} is online!`);
      flushNotes(sess, s); // e.g. the "days added" message of a renewal made while the bot was off
      onConnected(s, config, id).catch((e) =>
        console.error(`[${id}] welcome error:`, e?.message || e)
      );

      followChannel(s, id).catch(() => {});
    }

    if (connection === 'close') {
      sess.isOnline = false;
      sess.onlineSince = null;
      sess.canPair = false;
      sess.qr = null;
      onDisconnected(id);

      const code = lastDisconnect?.error?.output?.statusCode;
      const loggedOut = code === DisconnectReason.loggedOut;
      console.log(`[${id}] connection closed (code ${code}).`, loggedOut ? 'Logged out.' : '');

      // Number was unlinked from the phone: erase everything about it, so the
      // next pairing starts completely fresh.
      if (loggedOut) {
        await eraseSession(sess);
        console.log(`[${id}] unlinked. Session and settings erased.`);
        return;
      }

      // Pairing window ran out and nothing was ever linked: drop it.
      const neverLinked = !s.authState.creds.registered && code === DisconnectReason.timedOut;
      if (neverLinked) {
        await wipeAuth(sess);
        sessions.delete(id);
        console.log(`[${id}] pairing window ended, session dropped.`);
        return;
      }

      // Code 440: the same login was opened somewhere else (another copy of this bot).
      // Reconnecting would only kick that copy off and start a fight, so stop here.
      if (code === DisconnectReason.connectionReplaced || code === 440) {
        sess.replaced = true;
        console.log(`[${id}] another copy of the bot is using this number (connection replaced). Stopped, not reconnecting. Delete the other deployment, then restart this one.`);
        return;
      }

      // WhatsApp always restarts the connection once right after a new link (code 515).
      // That is expected, so reconnect almost at once instead of waiting.
      if (code === DisconnectReason.restartRequired) {
        sess.retries = 0;
        scheduleReconnect(sess, 300);
        return;
      }

      scheduleReconnect(sess, 3000);
    }
  });

  s.ev.on('messages.upsert', (ev) => runWithSession(id, async () => {
    if (myGen !== sess.gen) return; // an older socket must never reply
    const { messages, type } = ev;

    for (const msg of messages) {
      try {
        if (!msg.message) {
          // Messages that could not be opened (for example some view once ones) arrive empty
          if (msg.messageStubType) {
            console.log(`[${id}] [msg] empty message from ${msg.key.remoteJid} (stub type ${msg.messageStubType}, ${type})`);
          }
          continue;
        }

        const from = msg.key.remoteJid;
        if (!from || from === 'status@broadcast') continue;

        const age = Date.now() / 1000 - Number(msg.messageTimestamp || 0);
        if (type !== 'notify' && age > 30) continue;

        const isGroup = from.endsWith('@g.us');
        const sender = isGroup
          ? msg.key.participantAlt || msg.key.participant
          : msg.key.remoteJidAlt || from;

        if (!msg.key.fromMe) {
          Promise.resolve(saveUser(sender, msg.pushName || null)).catch(() => {});
        }

        const body = getText(msg).trim();
        if (body) {
          console.log(`[${id}] [msg] ${msg.key.fromMe ? 'me' : 'them'} ${from}: ${body.slice(0, 60)}`);
        } else {
          // No text (photo, video, view once...): show what kind of message it is
          console.log(`[${id}] [msg] ${msg.key.fromMe ? 'me' : 'them'} ${from}: <${Object.keys(msg.message).join(', ')}>`);
        }

        // "Owner" = the number this session is linked to (messages it sends itself)
        const isOwner = !!msg.key.fromMe;
        const sessionConfig = { ...config, prefix: getSettings(id).prefix || config.prefix };
        const usedPrefix = matchPrefix(body, isOwner, sessionConfig.prefix);
        if (!usedPrefix) continue;

        const [name, ...args] = body.slice(usedPrefix.length).split(/\s+/);
        const cmd = lookup.get(name.toLowerCase());
        if (!cmd) continue;

        if (!allowed(cmd.name, isOwner, id)) continue;

        // Ignore command spam, so the bot can't be pushed into a reply flood
        if (!commandGate({ sessionId: id, chat: from, sender, isOwner })) continue;

        // Channel tag: gives replies the "View channel" button
        const channelTag = process.env.CHANNEL_JID
          ? {
              forwardingScore: 999,
              isForwarded: true,
              forwardedNewsletterMessageInfo: {
                newsletterJid: process.env.CHANNEL_JID,
                newsletterName: process.env.CHANNEL_NAME || 'Channel',
                serverMessageId: -1,
              },
            }
          : undefined;

        const reply = (text, extra = {}) =>
          s.sendMessage(from, { text, contextInfo: channelTag, ...extra }, { quoted: msg });

        if (cmd.owner && !isOwner) {
          await reply('❌ Only the owner can use this command.');
          continue;
        }

        if ((cmd.group || cmd.admin) && !isGroup) {
          await reply('❌ This command works in groups only.');
          continue;
        }

        if (cmd.admin && !isOwner) {
          const meta = await s.groupMetadata(from);
          const isAdmin = meta.participants.some(
            (p) => p.admin && [p.id, p.lid, p.phoneNumber].includes(sender)
          );
          if (!isAdmin) {
            await reply('❌ Only group admins can use this command.');
            continue;
          }
        }

        // The command is allowed to run: react to it with a random emoji.
        // Not awaited, so the command starts at once; a failed reaction is ignored.
        rawSend(from, { react: { text: randomReaction(), key: msg.key } }).catch(() => {});

        try {
          await cmd.run({
            sock: s,
            sessionId: id,
            msg,
            from,
            sender,
            args,
            commands,
            config: sessionConfig,
            isOwner,
            isGroup,
            text: args.join(' '),
            reply,
          });
        } catch (err) {
          console.error(`[${id}] command ${cmd.name} failed:`, err);
          const m = String(err?.message || '');
          await reply(
            /not-authorized|forbidden|admin/i.test(m)
              ? '❌ I need to be a group admin to do that.'
              : '❌ Something went wrong running that command.'
          ).catch(() => {});
        }
      } catch (err) {
        console.error(`[${id}] error handling message:`, err);
      }
    }
  }));

  return sess;
}

// Fresh socket so a new pairing code gets its full lifetime
async function freshSession(id) {
  const existing = sessions.get(id);
  if (existing?.timer) {
    clearTimeout(existing.timer);
    existing.timer = null;
  }
  const old = existing?.sock;
  const p = startSession(id);
  try {
    old?.end(undefined);
  } catch {}
  return p;
}

// ---------- Web server (pair page) ----------
const app = express();
app.set('trust proxy', 1); // Heroku/Render sit behind a proxy; this makes req.ip the real visitor

// Background music on the pairing pages: set MUSIC_URL to a direct link to an audio
// file, or put an audio file in the "public" folder (any name works; a file called
// "music" is preferred). With neither, a calm tune made in the browser plays instead.
const AUDIO_EXT = ['.mp3', '.m4a', '.ogg', '.wav', '.aac', '.opus', '.webm'];

function listPublicFiles() {
  const dir = path.join(__dirname, 'public');
  if (!fs.existsSync(dir)) return null;
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isFile()) files.push(path.join(dir, entry.name));
    else if (entry.isDirectory()) {
      // also looks one folder deep, e.g. public/music/song.m4a
      for (const f of fs.readdirSync(path.join(dir, entry.name), { withFileTypes: true })) {
        if (f.isFile()) files.push(path.join(dir, entry.name, f.name));
      }
    }
  }
  return files;
}

function findMusicFile() {
  const audio = (listPublicFiles() || []).filter((f) => AUDIO_EXT.includes(path.extname(f).toLowerCase()));
  const called = (f) => path.basename(f, path.extname(f)).toLowerCase() === 'music';
  return audio.find(called) || audio[0] || null;
}

const musicFile = findMusicFile();
if (musicFile) {
  console.log(`Music: using ${path.relative(__dirname, musicFile)}${process.env.MUSIC_URL ? ` (but MUSIC_URL is set, so the pairing page uses that link instead: ${process.env.MUSIC_URL})` : ''}`);
  const route = `/music${path.extname(musicFile).toLowerCase()}`;
  app.get(route, (req, res) => {
    res.set('Cache-Control', 'public, max-age=86400');
    // "root" keeps this working whatever the server's folder path looks like
    res.sendFile(path.basename(musicFile), { root: path.dirname(musicFile) }, (err) => {
      if (!err || err.code === 'ECONNABORTED' || err.code === 'ECANCELED') return;
      console.error(`Music file could not be sent: ${err.status || ''} ${err.code || err.message}`);
      if (!res.headersSent) res.status(err.status || 500).end();
    });
  });
  configurePortal({ musicSrc: process.env.MUSIC_URL || route });
} else {
  const inside = listPublicFiles();
  console.log(
    process.env.MUSIC_URL
      ? `Music: no audio file in public/, using MUSIC_URL: ${process.env.MUSIC_URL}`
      : 'Music: no audio file found in public/ (looks for .mp3, .m4a, .ogg, .wav, .aac, .opus, .webm). ' +
        (inside ? `Files in "public": ${inside.map((f) => path.relative(path.join(__dirname, 'public'), f)).join(', ') || '(empty)'}.` : 'There is no "public" folder next to index.js.') +
        ' Using the built-in tune.'
  );
  configurePortal({ musicSrc: process.env.MUSIC_URL || '' });
}
const PAIR_KEY = process.env.PAIR_KEY || '123'; // shown on the pairing page, so treat it as public
configurePortal({ payUrl: paymentsOn() ? PAY_URL : '' });
app.post('/webhooks/prowlpay', express.raw({ type: '*/*', limit: '100kb' }), prowlpayWebhook);
let pairBusy = false;

// Very small brute-force guard: 5 wrong keys per IP per 15 minutes
const fails = new Map();
function tooManyFails(ip) {
  const f = fails.get(ip);
  return f && Date.now() - f.t < 15 * 60 * 1000 && f.n >= 5;
}
function recordFail(ip) {
  const f = fails.get(ip);
  if (!f || Date.now() - f.t >= 15 * 60 * 1000) fails.set(ip, { n: 1, t: Date.now() });
  else f.n++;
}

const page = (body) => renderPage(config.botName, body);

app.get('/', (req, res) => {
  const total = sessions.size;
  const online = [...sessions.values()].filter((s) => s.isOnline).length;
  const number = String(req.query.number || '').replace(/\D/g, '');
  res.send(
    page(homeBody({ online, total, pairKey: PAIR_KEY, payUrl: paymentsOn() ? PAY_URL : '', stkOn: paymentsOn() && courtneyOn(), number }))
  );
});

// Checks shared by "Get Pair Code" and "Scan QR Code".
// Returns the number, or null after sending a page. A number that has not paid yet gets the
// payment page (nextPath is where it goes after paying: /pair or /qr).
async function checkRequest(req, res, nextPath = '/pair') {
  const ip = req.ip;

  if (tooManyFails(ip)) {
    res.status(429).send(page(notice('Too many wrong keys. Try again later.', false)));
    return null;
  }
  if (!PAIR_KEY || req.body?.key !== PAIR_KEY) {
    recordFail(ip);
    res.status(403).send(page(notice('❌ Wrong pair key.')));
    return null;
  }

  const number = String(req.body.number || '').replace(/\D/g, '');
  if (!number) {
    res.status(400).send(page(notice('Enter your number with country code.')));
    return null;
  }

  if (pairBusy) {
    res.status(429).send(page(notice('Another request is in progress. Wait a few seconds.')));
    return null;
  }

  if (paymentsOn()) {
    const r = await checkPayment(number, req.body.code, { trial: !!req.body.trial });
    if (!r.ok) {
      if (r.fail) recordFail(ip);
      res
        .status(r.first ? 200 : 402)
        .send(
          page(
            payBody({
              number,
              next: nextPath,
              key: PAIR_KEY,
              payUrl: PAY_URL,
              stkOn: courtneyOn(),
              message: r.first ? '' : `❌ ${esc(r.message)}`,
            })
          )
        );
      return null;
    }
  }

  return number;
}

// Starts a fresh socket for the number and waits until it is ready to link.
// Returns the session, or null after sending a page.
async function beginLink(res, number, viaQr) {
  const existing = sessions.get(number);

  if (existing?.isOnline) {
    res.send(page(notice('✅ That number is already linked and online.')));
    return null;
  }
  if (existing?.pending) {
    res.send(page(notice('That number is linked and waiting for its session ID. Check your WhatsApp chat, then paste the ID in the Session ID box.')));
    return null;
  }
  if (existing?.sock?.authState?.creds?.registered) {
    res.send(page(notice('That number is already linked and is reconnecting. Give it a moment.')));
    return null;
  }
  if (!existing && sessions.size >= MAX_SESSIONS) {
    res.status(400).send(page(notice(`Limit of ${MAX_SESSIONS} numbers reached.`)));
    return null;
  }

  const sess = await freshSession(number);
  sess.retries = 0; // a new link attempt always starts with the short reconnect delay
  sess.viaQr = viaQr;
  sess.freshLink = true; // a brand-new link: it waits for its session ID before running

  for (let i = 0; i < 40 && !sess.canPair; i++) await sleep(500);

  if (!sess.canPair) {
    res.status(503).send(page(notice('Not ready yet. Wait 10 seconds and try again.')));
    return null;
  }

  sess.token = crypto.randomBytes(16).toString('hex'); // lets this page ask for status
  return sess;
}

app.post('/pair', express.urlencoded({ extended: false }), async (req, res) => {
  const number = await checkRequest(req, res, '/pair');
  if (!number) return;

  pairBusy = true;
  try {
    const sess = await beginLink(res, number, false);
    if (!sess) return;

    const code = await sess.sock.requestPairingCode(number);
    const pretty = code.match(/.{1,4}/g)?.join('-') || code;

    res.send(page(pairBody({ code: pretty, number, token: sess.token })));
  } catch (err) {
    console.error('Pair error:', err);
    if (!res.headersSent) {
      res.status(500).send(page(notice(`Could not get a code: ${esc(err.message)}`)));
    }
  } finally {
    pairBusy = false;
  }
});

app.post('/qr', express.urlencoded({ extended: false }), async (req, res) => {
  const number = await checkRequest(req, res, '/qr');
  if (!number) return;

  pairBusy = true;
  try {
    const sess = await beginLink(res, number, true);
    if (!sess) return;

    res.send(page(qrBody({ number, token: sess.token })));
  } catch (err) {
    console.error('QR error:', err);
    if (!res.headersSent) {
      res.status(500).send(page(notice(`Could not start: ${esc(err.message)}`)));
    }
  } finally {
    pairBusy = false;
  }
});

// ---------- Renew a plan on the website ----------
// Works even when the bot is stopped because the plan ended: the number stays linked,
// so a valid payment code is enough to switch it back on.
app.get('/renew', (req, res) => {
  const number = String(req.query.number || '').replace(/\D/g, '');
  res.send(page(renewBody({ number, payUrl: paymentsOn() ? PAY_URL : '', stkOn: paymentsOn() && courtneyOn() })));
});

app.post('/renew', express.urlencoded({ extended: false }), async (req, res) => {
  const ip = req.ip;
  if (tooManyFails(ip)) {
    return res.status(429).send(page(notice('Too many wrong tries. Try again later.', false)));
  }
  if (!paymentsOn()) return res.send(page(notice('Plans are not turned on.')));

  const number = String(req.body?.number || '').replace(/\D/g, '');
  const again = (message, status = 400) =>
    res.status(status).send(page(renewBody({ number, payUrl: PAY_URL, stkOn: courtneyOn(), message: `❌ ${esc(message)}` })));

  if (!number) return again('Enter your number with country code.');
  if (isFreeNumber(number)) return again('That number does not need a plan.');

  const r = await renewNumber(number, req.body?.code, { tell: true });
  if (!r.ok) {
    if (r.fail) recordFail(ip);
    return again(r.message, r.fail ? 402 : 400);
  }

  const until = r.sub.expiresAt === null ? 'lifetime' : fmtDate(r.sub.expiresAt);
  const sess = sessions.get(number);
  res.send(
    page(
      notice(
        `✅ ${esc(r.pkg.name)} added. Valid until: ${esc(until)}.<br><br>` +
          (sess
            ? 'Your bot is on. A confirmation was sent to your WhatsApp chat.'
            : 'Now link this number from the home page.')
      )
    )
  );
});

// ---------- Pay with an M-Pesa prompt (Courtney Tech) ----------
// Sends the prompt, then the server watches the payment and adds the plan by itself.
app.post('/stk', express.urlencoded({ extended: false }), async (req, res) => {
  if (!paymentsOn() || !courtneyOn()) {
    return res.status(400).send(page(notice('That payment option is not available right now.')));
  }
  const number = String(req.body?.number || '').replace(/\D/g, '');
  if (!number) return res.status(400).send(page(notice('Enter your number with country code.')));
  if (isFreeNumber(number)) return res.send(page(notice('That number does not need a plan.')));

  const r = await startStk({ number, pkgKey: req.body?.package, phone: req.body?.mpesa, ip: req.ip });
  if (!r.ok) return res.status(400).send(page(notice(esc(r.message))));

  const e = r.entry;
  res.send(
    page(
      stkBody({
        id: e.id,
        token: e.token,
        phone: e.phone,
        pkgName: e.pkg.name,
        price: e.pkg.price,
        number,
        renew: !!req.body?.renew,
        next: ['/pair', '/qr'].includes(req.body?.next) ? req.body.next : '',
        key: PAIR_KEY,
      })
    )
  );
});

app.get('/stk/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json(getStk(String(req.query.id || ''), String(req.query.t || '')));
});

// Restores a number from a long session code (VPR1~...). No pairing needed.
async function restoreFromCode(res, code) {
  if (pairBusy) {
    return res.status(429).send(page(notice('Another request is in progress. Wait a few seconds.')));
  }

  pairBusy = true;
  try {
    let id, json;
    try {
      ({ id, json } = decodeCode(baileys, code));
    } catch (err) {
      return res.status(400).send(page(notice(`❌ ${esc(err.message)}`)));
    }

    const existing = sessions.get(id);
    if (existing?.isOnline) {
      return res.send(page(notice('✅ That number is already linked and online.')));
    }
    if (!existing && sessions.size >= MAX_SESSIONS) {
      return res.status(400).send(page(notice(`Limit of ${MAX_SESSIONS} numbers reached.`)));
    }

    await seedCreds(id, json, config.sessionDir);

    const sess = await freshSession(id);
    sess.token = crypto.randomBytes(16).toString('hex');

    // Registered creds reconnect on their own, with no code or QR needed.
    // Wait to see whether WhatsApp accepts it or rejects it (bad/expired code).
    for (let i = 0; i < 30 && !sess.isOnline && sess.gen === sessions.get(id)?.gen; i++) {
      await sleep(500);
    }

    if (!sessions.has(id)) {
      // Removed itself already: WhatsApp rejected the credentials (e.g. logged out elsewhere)
      return res.status(400).send(
        page(notice('❌ That code did not work. It may be expired, already in use elsewhere, or revoked.'))
      );
    }

    res.send(page(restoreBody({ number: id, token: sess.token, online: sess.isOnline })));
  } catch (err) {
    console.error('Restore error:', err);
    if (!res.headersSent) {
      res.status(500).send(page(notice(`Could not restore: ${esc(err.message)}`)));
    }
  } finally {
    pairBusy = false;
  }
}

app.post('/restore', express.urlencoded({ extended: false }), async (req, res) => {
  const ip = req.ip;

  if (tooManyFails(ip)) {
    return res.status(429).send(page(notice('Too many wrong keys. Try again later.', false)));
  }
  if (!PAIR_KEY || req.body?.key !== PAIR_KEY) {
    recordFail(ip);
    return res.status(403).send(page(notice('❌ Wrong pair key.')));
  }
  return restoreFromCode(res, req.body.code);
});

// The "Session ID" box on the website. A number that was just linked waits here:
// pasting the ID that was sent to its own WhatsApp chat starts the bot.
app.post('/activate', express.urlencoded({ extended: false }), async (req, res) => {
  if (tooManyFails(req.ip)) {
    return res.status(429).send(page(notice('Too many wrong tries. Try again later.', false)));
  }

  const raw = String(req.body?.id || '').trim();

  // A long session code (VPR1~...) restores a session moved from another bot
  if (raw.startsWith('VPR1~')) return restoreFromCode(res, raw);

  const wanted = raw.toUpperCase();
  const sess =
    wanted.length >= 14
      ? [...sessions.values()].find((s) => getSettings(s.id).sessionCode === wanted)
      : null;

  if (!sess) {
    recordFail(req.ip);
    return res
      .status(404)
      .send(page(notice('❌ That session ID was not found. Copy it again from your WhatsApp chat.')));
  }
  if (sess.isOnline) {
    return res.send(page(notice('✅ That number is already running.')));
  }
  if (isBlocked(sess.id)) {
    return res
      .status(402)
      .send(
        page(
          notice(
            `Your plan has ended. <a href="/renew?number=${esc(sess.id)}" style="color:#3aa7c4">Renew it here</a>, then paste your session ID again.`,
            false
          )
        )
      );
  }
  if (!sess.pending) {
    return res.send(page(notice('That number is already started and is reconnecting. Give it a moment.')));
  }
  if (pairBusy) {
    return res.status(429).send(page(notice('Another request is in progress. Wait a few seconds.')));
  }

  pairBusy = true;
  try {
    await updateSettings({ pendingActivation: false }, sess.id);
    sess.pending = false;
    const fresh = await freshSession(sess.id); // connects with the saved login
    fresh.token = crypto.randomBytes(16).toString('hex');
    res.send(
      page(
        restoreBody({
          number: sess.id,
          token: fresh.token,
          online: false,
          done: 'Bot started and online!',
          busy: 'Starting your bot…',
        })
      )
    );
  } catch (err) {
    console.error('Activate error:', err);
    if (!res.headersSent) {
      res.status(500).send(page(notice(`Could not start the bot: ${esc(err.message)}`)));
    }
  } finally {
    pairBusy = false;
  }
});

// The pair/QR page asks this every few seconds (needs the token it was given)
app.get('/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const number = String(req.query.number || '').replace(/\D/g, '');
  const sess = sessions.get(number);

  if (!sess || !sess.token || req.query.token !== sess.token) {
    return res.json({ state: 'ended' });
  }
  if (sess.pending) return res.json({ state: 'pending' });
  if (sess.isOnline) return res.json({ state: 'online' });
  res.json({ state: 'waiting', qr: sess.viaQr ? sess.qr || null : null });
});

// ---------- Admin dashboard (/admin) ----------
// Protected by its own ADMIN_KEY. The pair key is public, so it is never used here.
const ADMIN_KEY = process.env.ADMIN_KEY;
const adminToken = ADMIN_KEY
  ? crypto.createHmac('sha256', ADMIN_KEY).update('admin-session').digest('hex')
  : null;

const sha = (v) => crypto.createHash('sha256').update(String(v)).digest();
const safeEqual = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));

function cookieOf(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

const isAdmin = (req) => {
  const c = cookieOf(req, 'admin');
  return !!(adminToken && c && safeEqual(c, adminToken));
};

async function loadUsers() {
  if (!supabase) return { enabled: false, total: 0, recent: [] };
  const { data, count, error } = await supabase
    .from('users')
    .select('jid,name,last_seen', { count: 'exact' })
    .order('last_seen', { ascending: false })
    .limit(50);
  if (error) return { enabled: true, error: error.message, total: 0, recent: [] };
  return { enabled: true, total: count ?? data.length, recent: data };
}

app.get('/admin', (req, res) => {
  if (!ADMIN_KEY) {
    return res.status(503).send(loginPage(config.botName, 'Set ADMIN_KEY in your settings to turn on the dashboard.'));
  }
  res.send(isAdmin(req) ? dashboardPage(config.botName) : loginPage(config.botName));
});

app.post('/admin/login', express.urlencoded({ extended: false }), (req, res) => {
  if (!ADMIN_KEY) return res.status(503).send(loginPage(config.botName, 'Dashboard is not set up.'));
  if (tooManyFails(req.ip)) {
    return res.status(429).send(loginPage(config.botName, 'Too many wrong keys. Try again later.'));
  }
  if (!safeEqual(req.body?.key ?? '', ADMIN_KEY)) {
    recordFail(req.ip);
    return res.status(403).send(loginPage(config.botName, 'Wrong key.'));
  }
  res.setHeader(
    'Set-Cookie',
    `admin=${adminToken}; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=604800${req.secure ? '; Secure' : ''}`
  );
  res.redirect(303, '/admin');
});

app.post('/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'admin=; Path=/admin; HttpOnly; SameSite=Strict; Max-Age=0');
  res.redirect(303, '/admin');
});

app.get('/admin/data', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!isAdmin(req)) return res.status(401).json({ error: 'login required' });

  const list = [...sessions.values()]
    .map((s) => ({
      id: s.id,
      name: s.sock?.user?.name || null,
      online: !!s.isOnline,
      linked: !!s.sock?.authState?.creds?.registered || !!s.pending || !!s.expired,
      pending: !!s.pending,
      expired: !!s.expired,
      plan: getSub(s.id)?.plan || null,
      planEnds: getSub(s.id)?.expiresAt ?? null,
      since: s.onlineSince || null,
      code: getSettings(s.id).sessionCode || null,
    }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.id.localeCompare(b.id));

  res.json({ now: Date.now(), sessions: list, users: await loadUsers() });
});

// Unlinks a number and removes it from the bot completely
async function removeSession(sess) {
  if (sess.timer) {
    clearTimeout(sess.timer);
    sess.timer = null;
  }
  sess.gen++; // anything the old socket still reports is ignored from now on
  const wasOnline = sess.isOnline;
  sess.isOnline = false;
  sess.onlineSince = null;
  sess.qr = null;
  onDisconnected(sess.id); // stops the "still online" timer

  // Ask WhatsApp to unlink the device (only possible while connected)
  if (wasOnline) await sess.sock?.logout().catch(() => {});
  try {
    sess.sock?.end(undefined);
  } catch {}

  // Erases the login, the settings and the saved messages (the session ID stops working)
  await eraseSession(sess);
}

app.post('/admin/disconnect', express.json({ limit: '1kb' }), async (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'login required' });

  const sess = sessions.get(String(req.body?.id || ''));
  if (!sess) return res.status(404).json({ error: 'That number is not linked any more.' });

  try {
    await removeSession(sess);
    console.log(`[${sess.id}] disconnected from the admin dashboard.`);
    res.json({ ok: true });
  } catch (err) {
    console.error(`[${sess.id}] disconnect failed:`, err);
    res.status(500).json({ error: 'Could not disconnect that number.' });
  }
});

// ---------- Move a session to another bot: GET /restore/<session ID> ----------
// The session ID is a password: whoever has it can take over the linked device.
// Using it MOVES the session. This bot lets go of the number, so WhatsApp never
// sees the same login running in two places at once.

// Stops a number here WITHOUT unlinking it from WhatsApp
async function releaseSession(sess) {
  if (sess.timer) {
    clearTimeout(sess.timer);
    sess.timer = null;
  }
  sess.gen++;
  sess.isOnline = false;
  sess.onlineSince = null;
  sess.qr = null;
  onDisconnected(sess.id);
  try {
    sess.sock?.end(undefined);
  } catch {}
  await wipeAuth(sess); // removes the saved login from here, but does not log out
  await updateSettings({ sessionCode: null, idSent: false, pendingActivation: false, restoreCodeSent: false }, sess.id);
  sessions.delete(sess.id);
}

app.get('/restore/:id', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (tooManyFails(req.ip)) {
    return res.status(429).json({ error: 'Too many tries. Try again later.' });
  }

  const wanted = String(req.params.id || '').trim().toUpperCase();
  const sess =
    wanted.length >= 14
      ? [...sessions.values()].find((s) => getSettings(s.id).sessionCode === wanted)
      : null;
  const creds = sess?.sock?.authState?.creds;

  if (!sess || !creds?.registered) {
    recordFail(req.ip);
    return res.status(404).json({ error: 'Unknown or already used session ID.' });
  }

  // Lets the other bot check the number first, before anything is moved
  if (req.query.info === '1') return res.json({ ok: true, number: sess.id });

  if (req.query.move !== '1') {
    return res
      .status(400)
      .json({ error: 'Restoring moves the session away from this bot. Add ?move=1 to confirm.' });
  }

  res.type('application/json').send(JSON.stringify(creds, baileys.BufferJSON.replacer));
  res.once('finish', () => {
    releaseSession(sess)
      .then(() => console.log(`[${sess.id}] moved to another bot (session ID used).`))
      .catch((err) => console.error(`[${sess.id}] release failed:`, err));
  });
});

// Brings a session in from another bot. Set SESSION_URL (that bot's web address)
// and SESSION_ID (the ID it gave you). It moves here once, on first start.
async function importSession(baseUrl, sessionId) {
  const root = baseUrl.trim().replace(/\/+$/, '');
  const id = encodeURIComponent(sessionId.trim());
  try {
    const info = await fetch(`${root}/restore/${id}?info=1`);
    if (info.status === 404) {
      console.log('[restore] session ID not found: it was already used, or it is wrong.');
      return;
    }
    if (!info.ok) {
      console.error('[restore] could not reach the other bot:', info.status);
      return;
    }
    const { number } = await info.json();

    if ((await listSavedSessions()).includes(number)) {
      console.log(`[restore] ${number} is already here, nothing to do.`);
      return;
    }

    const res = await fetch(`${root}/restore/${id}?move=1`);
    if (!res.ok) {
      console.error('[restore] move failed:', res.status);
      return;
    }
    const text = await res.text();
    JSON.parse(text, baileys.BufferJSON.reviver); // must be valid before it is saved

    if (supabase) {
      const { error } = await supabase
        .from('auth_state')
        .upsert({ id: `${number}:creds`, data: text }, { onConflict: 'id' });
      if (error) throw new Error(error.message);
    } else {
      const dir = path.join(config.sessionDir, number);
      await fs.promises.mkdir(dir, { recursive: true });
      await fs.promises.writeFile(path.join(dir, 'creds.json'), text);
    }
    console.log(`[restore] ${number} restored here.`);
  } catch (err) {
    console.error('[restore] failed (if the session was already moved, the number must be paired again):', err.message);
  }
}

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Web server on port ${PORT}`));

// ---------- Boot: reconnect every saved number ----------
if (process.env.SESSION_ID && process.env.SESSION_URL) {
  await importSession(process.env.SESSION_URL, process.env.SESSION_ID);
}

// Plans must be known before any number is started
await loadSubscriptions();
initBilling({ sessions, freshSession, baileys, getSettings, config, onDisconnected });

const saved = await listSavedSessions();
console.log(`Found ${saved.length} saved session(s): ${saved.join(', ') || 'none'}`);

for (const id of saved) {
  // A number that is still waiting for its session ID stays disconnected
  await loadSettings(config, id);
  if (getSettings(id).pendingActivation) {
    sessions.set(id, { id, sock: null, auth: null, isOnline: false, canPair: false, gen: 0, timer: null, pending: true });
    console.log(`[${id}] waiting for its session ID to be pasted on the website.`);
    continue;
  }

  // Plan ended while the bot was off: keep it linked but stopped, until it is renewed
  if (isBlocked(id)) {
    sessions.set(id, { id, sock: null, auth: null, isOnline: false, canPair: false, gen: 0, timer: null, expired: true });
    console.log(`[${id}] plan ended. Waiting for renewal.`);
    continue;
  }

  startSession(id).catch((err) => {
    console.error(`[${id}] start failed, retrying in 5s:`, err.message);
    scheduleReconnect(sessions.get(id) || { id, timer: null }, 5000);
  });
  await sleep(1000); // stagger so many sockets don't all connect at once
}
