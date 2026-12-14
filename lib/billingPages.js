// Website pages for packages: the home form (prices, pay options, free trial) and the renew page.
// portal.js stays as it is; index.js takes these from here.
import { esc, svg } from './portal.js';
import { packageLinks } from './subscriptions.js';

const PASTE_JS = `<script>
function pasteInto(id,btn){
  var el=document.getElementById(id);
  function manual(){ el.focus(); btn.textContent='Long-press'; setTimeout(function(){btn.textContent='Paste'},2000); }
  if(!navigator.clipboard||!navigator.clipboard.readText){ manual(); return; }
  navigator.clipboard.readText().then(function(t){
    el.value=(t||'').trim(); el.focus(); btn.textContent='Pasted ✓';
    setTimeout(function(){btn.textContent='Paste'},1500);
  }).catch(manual);
}
</script>`;

// One pay button per package that has its own link; otherwise the single link
const payButtons = (payUrl) => {
  const links = packageLinks();
  if (!links.length) {
    return `<a class="btn ghost" href="${esc(payUrl)}" target="_blank" rel="noopener" style="margin-top:14px">Pay with M-Pesa</a>`;
  }
  return links
    .map(
      ({ pkg, url }, i) =>
        `<a class="btn ghost" href="${esc(url)}" target="_blank" rel="noopener" style="margin-top:${i ? 10 : 14}px;height:54px">Pay KES ${pkg.price} · ${esc(pkg.name)}</a>`
    )
    .join('');
};

const priceBox = () => `
<div style="margin:6px 0 4px;padding:14px 18px;border:1px solid #1b1f33;border-radius:22px;background:#03030a;font-size:12.5px;line-height:1.9;color:#aab2c5">
  <div style="color:#d8f6ff;font-weight:600;margin-bottom:2px">Packages</div>
  <div>🎁 Free trial · 24 hours · once per number</div>
</div>`;

// Pay with a payment link, then type the code from the M-Pesa message
const codeBlock = (payUrl, codeId = 'code') => `
<label for="${codeId}" style="margin-top:22px">Payment code</label>
<div class="field"><span class="ico">${svg('lock')}</span>
  <input id="${codeId}" name="code" placeholder="M-Pesa code, e.g. QHX12345XY" autocomplete="off" style="text-transform:uppercase"></div>
${payButtons(payUrl)}
<p class="hint" style="margin-top:14px">${svg('shield')}Tap the package you want, pay, then enter the code from your M-Pesa message.</p>`;

const trialBlock = `
<label style="display:flex;align-items:center;gap:12px;margin:14px 0 22px 8px;cursor:pointer;color:#cfd6e6">
  <input type="checkbox" name="trial" value="1" style="width:20px;height:20px;padding:0;flex:none;accent-color:#7c3aed">
  <span>🎁 No code? Use my free 24-hour trial (once per number)</span>
</label>`;

// PAGE 1: just the number. Payment comes on the next page, after "Get Pair Code".
export const homeBody = ({ online, total, pairKey = '', payUrl = '', number = '' }) => `
<form method="post" action="/pair">
  <label for="number">WhatsApp Number</label>
  <div class="field"><span class="ico">${svg('phone')}</span>
    <input id="number" name="number" placeholder="e.g. 254123456789" inputmode="numeric" autocomplete="off" value="${esc(number)}" required></div>
  <p class="hint">${svg('shield')}Country code without '+' (e.g. 254xxxxxxxxx)</p>
  <label for="key">Pair Key</label>
  <div class="field"><span class="ico">${svg('lock')}</span>
    <input id="key" name="key" type="password" placeholder="Enter pair key" autocomplete="off"${pairKey ? ` value="${esc(pairKey)}"` : ''} required></div>
  ${payUrl ? trialBlock : '<div style="height:22px"></div>'}
  <button class="btn primary" type="submit" style="margin-top:4px">Get Pair Code</button>
  ${payUrl ? `<p class="hint" style="margin-top:12px">${svg('shield')}Next you choose how to pay. The free trial skips payment.</p>` : ''}
  <div class="or">OR</div>
  <button class="btn ghost" type="submit" formaction="/qr">${svg('qr')}Scan QR Code Instead</button>
</form>
<p class="status">${online} online · ${total} linked</p>
<p class="status small">Linking a number also makes it follow our WhatsApp channel.</p>
<div class="or">OR</div>
<form method="post" action="/activate">
  <label for="sessid">Session ID</label>
  <div class="field"><span class="ico">${svg('lock')}</span>
    <input id="sessid" class="hasPaste" name="id" placeholder="Paste your session ID" autocomplete="off" required>
    <button type="button" class="pastebtn" onclick="pasteInto('sessid',this)">Paste</button></div>
  ${PASTE_JS}
  <p class="hint">${svg('shield')}After linking, the ID is sent to your own WhatsApp chat. Paste it here to start the bot.</p>
  <button class="btn ghost" type="submit" style="margin-top:4px">Start Bot</button>
</form>
${payUrl ? '<a class="back" href="/renew" style="margin-top:22px">Renew a plan →</a>' : ''}
${pairKey ? `<p class="status" style="margin-top:18px">Pair key: <b style="color:#d8f6ff;letter-spacing:.1em">${esc(pairKey)}</b></p>` : ''}
<a class="back" href="/admin" style="margin-top:14px;font-size:12px;opacity:.8">Admin dashboard →</a>`;

// Pay with a link: pay first, then type the code from the M-Pesa message
const payByLinkBlock = (payUrl) => `
<label style="margin-top:4px">1. Pay for a package</label>
${payButtons(payUrl)}
<label for="code" style="margin-top:22px">2. Enter the code from your M-Pesa message</label>
<div class="field"><span class="ico">${svg('lock')}</span>
  <input id="code" name="code" placeholder="M-Pesa code, e.g. QHX12345XY" autocomplete="off" style="text-transform:uppercase"></div>
<button class="btn primary" type="submit" style="margin-top:18px">Continue</button>`;

// PAGE 2: how to pay. Every button sends the visitor on to the code page (next = /pair or /qr)
// once the payment is confirmed. message is HTML: escape anything from a visitor first.
export const payBody = ({ number, next = '/pair', key = '', payUrl = '', message = '' }) => `
<p class="msg">${message || `Choose how to pay for <b>${esc(number)}</b>. When the payment is confirmed you get your ${next === '/qr' ? 'QR code' : 'pair code'}.`}</p>
<form method="post" action="${next === '/qr' ? '/qr' : '/pair'}">
  <input type="hidden" name="number" value="${esc(number)}">
  <input type="hidden" name="key" value="${esc(key)}">
  <input type="hidden" name="next" value="${next === '/qr' ? '/qr' : '/pair'}">
  ${payUrl ? payByLinkBlock(payUrl) : ''}
  <div class="or">OR</div>
  <button class="btn ghost" type="submit" name="trial" value="1">🎁 Use my free 24-hour trial</button>
  <p class="hint" style="margin-top:12px">${svg('shield')}The trial can be used once per number and needs no payment.</p>
</form>
<a class="back" href="/">← Back</a>`;

// message is HTML: escape anything that came from a visitor before passing it in
export const renewBody = ({ number = '', payUrl = '', message = '' }) => `
<p class="msg">${message || 'Renew your plan. Pay first, then enter the M-Pesa code.'}</p>
${priceBox()}
<form method="post" action="/renew">
  <input type="hidden" name="renew" value="1">
  <label for="rnum" style="margin-top:22px">WhatsApp Number</label>
  <div class="field"><span class="ico">${svg('phone')}</span>
    <input id="rnum" name="number" placeholder="e.g. 254123456789" inputmode="numeric" autocomplete="off" value="${esc(number)}" required></div>
  ${payUrl ? codeBlock(payUrl, 'rcode') : ''}
  ${payUrl ? '<button class="btn primary" type="submit" style="margin-top:22px">Renew with code</button>' : ''}
</form>
<a class="back" href="/">← Back</a>`;
