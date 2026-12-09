// Look and feel of the pairing page. Pure functions that return HTML.

export const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICON = {
  phone:
    'M6.6 10.8a15.1 15.1 0 006.6 6.6l2.2-2.2a1 1 0 011-.25 11.4 11.4 0 003.6.6 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.6 3.6a1 1 0 01-.25 1z',
  lock:
    'M17 9h-1V7a4 4 0 00-8 0v2H7a2 2 0 00-2 2v8a2 2 0 002 2h10a2 2 0 002-2v-8a2 2 0 00-2-2zM10 7a2 2 0 014 0v2h-4V7z',
  shield: 'M12 2l8 3v6c0 5-3.4 9.4-8 11-4.6-1.6-8-6-8-11V5l8-3z',
  qr:
    'M3 3h8v8H3V3zm2 2v4h4V5H5zm8-2h8v8h-8V3zm2 2v4h4V5h-4zM3 13h8v8H3v-8zm2 2v4h4v-4H5zm8-2h3v3h-3v-3zm5 0h3v3h-3v-3zm-5 5h3v3h-3v-3zm5 0h3v3h-3v-3z',
};

export const svg = (name) =>
  `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="${ICON[name]}"/></svg>`;

export const CSS = `
:root{--teal:#3aa7c4;--muted:#6b7285}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#cfd6e6;display:flex;align-items:center;justify-content:center;padding:24px;min-height:100vh;background:radial-gradient(60% 38% at 88% 28%,rgba(37,99,235,.26),transparent 70%),radial-gradient(60% 38% at 8% 96%,rgba(124,58,237,.30),transparent 70%),#050510}
.card{position:relative;width:100%;max-width:420px;border-radius:44px;padding:46px 26px 34px;border:3px solid transparent;background:linear-gradient(#070714,#070714) padding-box,conic-gradient(from 315deg,#f97316,#a855f7,#06b6d4,#22c55e,#f97316) border-box}
h1{margin:0;text-align:center;font:700 28px/1.2 "Space Grotesk",Inter,system-ui,sans-serif;color:#d8f6ff;letter-spacing:.02em}
.sub{margin:14px 0 38px;text-align:center;font-size:11px;letter-spacing:.35em;color:var(--teal);font-weight:500}
label{display:block;margin:0 0 10px 8px;font-size:13px;color:#aab2c5}
.field{position:relative}
.ico{position:absolute;left:24px;top:50%;transform:translateY(-50%);color:var(--teal);display:flex}
input{width:100%;height:62px;padding:0 20px 0 58px;border-radius:999px;border:1px solid #1b1f33;background:#03030a;color:#fff;font:500 16px Inter,system-ui,sans-serif;letter-spacing:.03em;outline:none}
input::placeholder{color:#4a5063}
input:focus{border-color:var(--teal)}
.hint{display:flex;align-items:center;gap:6px;margin:10px 0 22px 14px;font-size:11px;color:var(--muted)}
.hint svg{width:12px;height:12px}
.ta{width:100%;min-height:90px;padding:16px 18px;border-radius:24px;border:1px solid #1b1f33;background:#03030a;color:#fff;font:500 13px/1.5 ui-monospace,monospace;outline:none;resize:vertical}
.ta:focus{border-color:var(--teal)}
.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;height:62px;border:0;border-radius:999px;cursor:pointer;font-family:inherit;text-decoration:none}
.primary{background:linear-gradient(90deg,#7c3aed,#ec4899);color:#fff;font-weight:700;font-size:14px;letter-spacing:.2em;text-transform:uppercase;box-shadow:0 10px 30px rgba(168,85,247,.35)}
.ghost{background:#121528;border:1px solid #1c2b3f;color:var(--teal);font-weight:600;font-size:14px;letter-spacing:.06em}
.or{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;gap:16px;margin:26px 0;font-size:11px;letter-spacing:.2em;color:#4a5063}
.or::before,.or::after{content:"";height:1px;background:#1b1f33}
.status{margin:24px 0 0;text-align:center;font-size:12px;color:var(--muted)}
.status.small{margin-top:6px;font-size:11px;opacity:.8}
.msg{margin:0 0 18px;text-align:center;font-size:14px;line-height:1.55;color:#aab2c5}
.msg.small{font-size:12px;color:var(--muted);margin:16px 0 0}
.code{margin:6px 0 22px;text-align:center;font:700 34px "Space Grotesk",Inter,sans-serif;letter-spacing:.16em;color:#fff}
.qrbox{width:fit-content;margin:0 auto 18px;padding:14px;border-radius:20px;background:#fff}
.musicbtn{position:absolute;top:16px;right:18px;width:38px;height:38px;border-radius:50%;border:1px solid #1c2b3f;background:#121528;color:var(--teal);font-size:16px;line-height:1;cursor:pointer;z-index:10;padding:0}
.musichint{position:fixed;left:50%;bottom:22px;transform:translateX(-50%);padding:10px 16px;border-radius:999px;background:#121528;border:1px solid #1c2b3f;color:var(--teal);font:600 12px Inter,system-ui,sans-serif;letter-spacing:.04em;z-index:20;pointer-events:none;white-space:nowrap;animation:mhint 2.4s ease-in-out infinite}
@keyframes mhint{0%,100%{opacity:.65}50%{opacity:1}}
.musicsplash{position:fixed;left:0;right:0;top:0;bottom:0;z-index:50;display:flex;align-items:center;justify-content:center;background:rgba(5,5,16,.88);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);cursor:pointer;text-align:center;color:#d8f6ff;font-family:Inter,system-ui,sans-serif}
.musicsplash b{display:block;font-size:54px;line-height:1;margin-bottom:14px;animation:mhint 2.4s ease-in-out infinite}
.musicsplash span{display:block;font:700 22px "Space Grotesk",Inter,sans-serif;letter-spacing:.04em}
.musicsplash small{display:block;margin-top:10px;font-size:12px;color:var(--muted);letter-spacing:.08em}
.hasPaste{padding-left:52px;padding-right:84px;font-size:15px;letter-spacing:0}
.pastebtn{position:absolute;right:10px;top:50%;transform:translateY(-50%);height:40px;padding:0 13px;border-radius:999px;border:1px solid #1c2b3f;background:#121528;color:var(--teal);font:600 12px Inter,system-ui,sans-serif;cursor:pointer}
.back{display:block;margin-top:22px;text-align:center;font-size:13px;color:var(--teal);text-decoration:none}
`;


// ---------- Background music ----------
// Plays a track if one is set (MUSIC_URL, or public/music.mp3 / .m4a), otherwise a calm
// tune made in the browser itself. Browsers do not allow sound to start by itself,
// so it first tries to start straight away; if the browser blocks that, a small
// "Tap anywhere to play music" note appears and it starts on the first tap.
// The 🔊 button turns it off.
let MUSIC_SRC = '';
// The ProwlPay link. When it is empty, the payment box and Pay button are hidden.
let PAY_URL = '';
export const configurePortal = ({ musicSrc, payUrl } = {}) => {
  if (musicSrc !== undefined) MUSIC_SRC = musicSrc;
  if (payUrl !== undefined) PAY_URL = payUrl;
};

const musicWidget = (src) => `
<button id="music" class="musicbtn" type="button" aria-label="Turn music on or off" aria-pressed="false">🔇</button>
<script>
(function(){
  var SRC=${JSON.stringify(src || '').replace(/</g, '\\u003c')};
  var btn=document.getElementById('music');
  var wantOn=true;
  try{ wantOn=localStorage.getItem('musicOff')!=='1'; }catch(e){}
  var player=null, waiting=false, lastStart=0, hiddenPause=false, hint=null;

  // "Tap anywhere to play music" note, shown only while the browser is blocking sound
  function showHint(){
    if(hint||!wantOn||!document.body) return;
    var ok=false; try{ ok=sessionStorage.getItem('musicOk')==='1'; }catch(e){}
    hint=document.createElement('div');
    if(ok){ hint.className='musichint'; hint.textContent='🎵 Tap anywhere to play music'; }
    else { hint.className='musicsplash'; hint.innerHTML='<div><b>🎵</b><span>Tap to enter</span><small>THE MUSIC STARTS WHEN YOU TAP</small></div>'; }
    document.body.appendChild(hint);
  }
  function hideHint(){ if(hint){ if(hint.parentNode) hint.parentNode.removeChild(hint); hint=null; } }

  // A calm tune made right in the browser (no file needed)
  function Gen(){
    var AC=window.AudioContext||window.webkitAudioContext;
    if(!AC) return null;
    var ctx=new AC();
    var master=ctx.createGain(); master.gain.value=0; master.connect(ctx.destination);
    var lp=ctx.createBiquadFilter(); lp.type='lowpass'; lp.frequency.value=1400; lp.connect(master);
    var chords=[[220,261.63,329.63,392],[174.61,220,261.63,349.23],[130.81,196,261.63,329.63],[196,246.94,293.66,392]];
    var scale=[523.25,587.33,659.25,783.99,880,1046.5];
    var step=0, timer=null, running=false;
    function pad(f,t,d){
      var o=ctx.createOscillator(), g=ctx.createGain();
      o.type='sine'; o.frequency.value=f; o.detune.value=(Math.random()-0.5)*12;
      g.gain.setValueAtTime(0,t); g.gain.linearRampToValueAtTime(0.09,t+1.6); g.gain.linearRampToValueAtTime(0,t+d);
      o.connect(g); g.connect(lp); o.start(t); o.stop(t+d+0.1);
    }
    function pluck(f,t){
      var o=ctx.createOscillator(), g=ctx.createGain();
      o.type='triangle'; o.frequency.value=f;
      g.gain.setValueAtTime(0,t); g.gain.linearRampToValueAtTime(0.07,t+0.02); g.gain.exponentialRampToValueAtTime(0.0008,t+1.4);
      o.connect(g); g.connect(lp); o.start(t); o.stop(t+1.5);
    }
    function bar(){
      if(!running) return;
      var t=ctx.currentTime+0.05, c=chords[step%4]; step++;
      for(var i=0;i<c.length;i++) pad(c[i],t,5.2);
      pad(c[0]/2,t,5.2);
      for(var k=0;k<8;k++){ if(Math.random()<0.75) pluck(scale[Math.floor(Math.random()*scale.length)],t+k*0.5); }
      timer=setTimeout(bar,4000);
    }
    return {
      start:function(){
        if(ctx.state==='suspended') ctx.resume();
        running=true;
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.linearRampToValueAtTime(0.5,ctx.currentTime+1.5);
        if(!timer) bar();
      },
      stop:function(){
        running=false; clearTimeout(timer); timer=null;
        master.gain.cancelScheduledValues(ctx.currentTime);
        master.gain.linearRampToValueAtTime(0,ctx.currentTime+0.4);
        setTimeout(function(){ if(!running) ctx.suspend(); },500);
      },
      playing:function(){ return running && ctx.state==='running'; }
    };
  }

  // A music file (picks up where it left off when the visitor moves to the next page)
  function File(){
    var a=new Audio(SRC); a.loop=true; a.volume=0.4; a.preload='auto';
    if(window.__mlog){
      ['error','loadedmetadata','canplay','playing','pause','stalled','waiting','ended'].forEach(function(n){
        a.addEventListener(n,function(){
          window.__mlog('audio event: '+n+(n==='error'&&a.error?' (code '+a.error.code+' '+(a.error.message||'')+')':'')+' [readyState '+a.readyState+']');
        });
      });
    }
    var t=0; try{ t=parseFloat(sessionStorage.getItem('musicT')||'0')||0; }catch(e){}
    if(t) a.addEventListener('loadedmetadata',function(){ try{ a.currentTime=t; }catch(e){} },{once:true});
    setInterval(function(){ if(!a.paused){ try{ sessionStorage.setItem('musicT',String(a.currentTime)); }catch(e){} } },1000);
    // Gentle fade-in once it is really playing (phones that lock the volume just skip the fade)
    function fadeIn(){
      var t0=Date.now(), iv=setInterval(function(){
        var k=Math.min(1,(Date.now()-t0)/1500);
        try{ a.volume=0.4*k; }catch(e){}
        if(k>=1) clearInterval(iv);
      },50);
    }
    return {
      start:function(){
        try{ a.volume=0; }catch(e){}
        var r=a.play();
        if(r&&r.then) r.then(fadeIn,function(){ try{ a.volume=0.4; }catch(e){} });
        return r;
      },
      stop:function(){ a.pause(); },
      playing:function(){ return !a.paused; }
    };
  }

  function make(){ if(!player) player=SRC?File():Gen(); return player; }
  function ui(){
    var on=!!(player&&player.playing());
    btn.textContent=on?'🔊':'🔇'; btn.setAttribute('aria-pressed',on?'true':'false');
    if(on){ hideHint(); try{ sessionStorage.setItem('musicOk','1'); }catch(e){} }
  }

  function waitForTap(){
    if(waiting) return; waiting=true;
    showHint();
    // pointerup / touchend / click count as a real tap on every phone and browser
    var evs=['pointerup','touchend','click','keydown'];
    function go(){ evs.forEach(function(e){ document.removeEventListener(e,go,true); }); waiting=false; if(wantOn) begin(); }
    evs.forEach(function(e){ document.addEventListener(e,go,true); });
  }

  function begin(){
    var p=make();
    if(!p){ btn.style.display='none'; return; }
    lastStart=Date.now();
    var r; try{ r=p.start(); }catch(e){ r=Promise.reject(e); }
    Promise.resolve(r).then(function(){
      if(window.__mlog) window.__mlog('play() accepted by the browser');
      setTimeout(function(){ if(p.playing()) ui(); else waitForTap(); },400);
    }).catch(function(err){
      if(window.__mlog) window.__mlog('play() rejected: '+(err&&err.name)+' '+(err&&err.message));
      if(err&&err.name&&err.name!=='NotAllowedError'&&SRC){ SRC=''; player=null; begin(); }  // file is missing or not playable: use the built-in tune
      else { ui(); waitForTap(); }
    });
  }

  function stop(){ if(player) player.stop(); hideHint(); ui(); }

  btn.addEventListener('click',function(){
    if(Date.now()-lastStart<700) return;            // the same tap that just started it
    if(player&&player.playing()){ wantOn=false; try{ localStorage.setItem('musicOff','1'); }catch(e){} stop(); }
    else { wantOn=true; try{ localStorage.setItem('musicOff','0'); }catch(e){} begin(); }
  });

  // Be polite: pause when the visitor leaves the tab, resume when they come back
  document.addEventListener('visibilitychange',function(){
    if(document.hidden){ if(player&&player.playing()){ hiddenPause=true; stop(); } }
    else if(hiddenPause&&wantOn){ hiddenPause=false; begin(); }
  });

  window.__music={ playing:function(){ return !!(player&&player.playing()); } };

  // Open the page with ?musicdebug=1 to see why the music is not playing
  if(/musicdebug/.test(location.search)){
    var box=document.createElement('div');
    box.style.cssText='position:fixed;left:8px;right:8px;top:8px;max-height:45vh;overflow:auto;padding:10px;background:rgba(0,0,0,.88);color:#9fe;font:11px/1.5 ui-monospace,monospace;z-index:99;border-radius:10px;word-break:break-all';
    document.body.appendChild(box);
    window.__mlog=function(m){ var d=document.createElement('div'); d.textContent=m; box.appendChild(d); };
    window.__mlog('music source: '+(SRC||'(none: built-in tune)'));
    window.__mlog('browser: '+navigator.userAgent);
    if(SRC){
      fetch(SRC,{method:'HEAD'}).then(function(r){
        window.__mlog('file check: HTTP '+r.status+', type '+r.headers.get('content-type')+', size '+r.headers.get('content-length'));
      }).catch(function(e){ window.__mlog('file check failed: '+e); });
    }
  }

  if(wantOn) begin(); else ui();
})();
</script>`;

// Full page: gradient card with the bot name on top
export const page = (botName, body, subtitle = 'SESSION PORTAL', { music = true } = {}) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(botName)} · Session Portal</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Space+Grotesk:wght@700&display=swap" rel="stylesheet">
<style>${CSS}</style></head>
<body><main class="card">
<h1>${esc(botName)}</h1>
<p class="sub">${esc(subtitle)}</p>
${body}
${music ? musicWidget(MUSIC_SRC) : ''}</main></body></html>`;

// A short message, with an optional link back to the form
export const notice = (text, back = true) =>
  `<p class="msg">${text}</p>${back ? '<a class="back" href="/">← Back</a>' : ''}`;

export const homeBody = ({ online, total, pairKey = '' }) => `
<form method="post" action="/pair">
  <label for="number">WhatsApp Number</label>
  <div class="field"><span class="ico">${svg('phone')}</span>
    <input id="number" name="number" placeholder="e.g. 254123456789" inputmode="numeric" autocomplete="off" required></div>
  <p class="hint">${svg('shield')}Country code without '+' (e.g. 254xxxxxxxxx)</p>
  <label for="key">Pair Key</label>
  <div class="field"><span class="ico">${svg('lock')}</span>
    <input id="key" name="key" type="password" placeholder="Enter pair key" autocomplete="off"${pairKey ? ` value="${esc(pairKey)}"` : ''} required></div>
  ${PAY_URL ? `<label for="code" style="margin-top:22px">Payment code</label>
  <div class="field"><span class="ico">${svg('lock')}</span>
    <input id="code" name="code" placeholder="M-Pesa code, e.g. QHX12345XY" autocomplete="off" style="text-transform:uppercase" required></div>
  <a class="btn ghost" href="${esc(PAY_URL)}" target="_blank" rel="noopener" style="margin-top:14px">Pay with M-Pesa</a>
  <p class="hint">${svg('shield')}Tap Pay, then come back and enter the code from your M-Pesa message.</p>` : ''}
  <button class="btn primary" type="submit" style="margin-top:${PAY_URL ? '4px' : '24px'}">Get Pair Code</button>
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
${pairKey ? `<p class="status" style="margin-top:18px">Pair key: <b style="color:#d8f6ff;letter-spacing:.1em">${esc(pairKey)}</b></p>` : ''}
<a class="back" href="/admin" style="margin-top:14px;font-size:12px;opacity:.8">Admin dashboard →</a>`;

// Shown once a number is linked: its session ID was sent to its own WhatsApp chat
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

const ACT_FORM = `
<form id="actform" method="post" action="/activate" style="display:none;margin-top:18px">
  <label for="sid2">Session ID</label>
  <div class="field"><span class="ico">${svg('lock')}</span>
    <input id="sid2" class="hasPaste" name="id" placeholder="Paste your session ID" autocomplete="off" required>
    <button type="button" class="pastebtn" onclick="pasteInto('sid2',this)">Paste</button></div>
  ${PASTE_JS}
  <button class="btn primary" type="submit" style="margin-top:18px">Start Bot</button>
</form>`;

// Shown after "Get Pair Code": the code, a copy button, a countdown, and a live "linked" check
export const pairBody = ({ code, number, token }) => `
<div id="pairbox">
<p class="msg">Enter this code in WhatsApp now</p>
<div class="code">${esc(code)}</div>
<button class="btn primary" id="copy" type="button">Copy Code</button>
</div>
<p class="msg small" id="t">Expires in about 90s</p>
${ACT_FORM}
<p class="msg small" id="howto">WhatsApp → Settings → Linked Devices → Link a Device → Link with phone number instead. Don't refresh this page, because that makes a new code and cancels this one.</p>
<script>
(function(){
  function showActivate(){
    var pb=document.getElementById('pairbox'); if(pb) pb.style.display='none';
    var hw=document.getElementById('howto'); if(hw) hw.style.display='none';
    var qb=document.querySelector('.qrbox'); if(qb) qb.style.display='none';
    document.getElementById('t').textContent='✅ Linked! Your session ID was sent to your own WhatsApp chat. Copy it, then paste it below to start the bot.';
    document.getElementById('actform').style.display='block';
  }
  var code='${esc(code)}', s=90, done=false, t=document.getElementById('t');
  document.getElementById('copy').onclick=function(){
    try{navigator.clipboard.writeText(code.replace(/-/g,''))}catch(e){}
    this.textContent='Copied ✓';
  };
  setInterval(function(){
    if(done) return;
    s--;
    t.textContent = s>0 ? 'Expires in about '+s+'s' : 'Expired. Go back and get a new code.';
  },1000);
  setInterval(function(){
    if(done) return;
    fetch('/status?number=${number}&token=${token}').then(function(r){return r.json()}).then(function(d){
      if(d.state==='pending'){ done=true; showActivate(); }
      else if(d.state==='online'){
        done=true;
        document.getElementById('pairbox').style.display='none';
        document.getElementById('howto').style.display='none';
        t.textContent='✅ Bot is running. You can close this page.';
      }
    }).catch(function(){});
  },3000);
})();
</script>`;

// Shown after "Scan QR Code Instead": a QR that refreshes itself
// Shown after restoring from a session code: no code/QR to display, just a status check
export const restoreBody = ({ number, token, online, done = 'Restored and online!', busy = 'Reconnecting with the restored session…' }) => `
<p class="msg">${online ? '✅ ' + done : busy}</p>
<p class="msg small" id="t">${online ? 'You can close this page.' : 'This can take a few seconds.'}</p>
<script>
(function(){
  var done=${online ? 'true' : 'false'};
  if(done) return;
  var t=document.getElementById('t');
  var tries=0;
  var iv=setInterval(function(){
    tries++;
    fetch('/status?number=${number}&token=${token}').then(function(r){return r.json()}).then(function(d){
      if(d.state==='online'){clearInterval(iv);t.parentNode.previousElementSibling ? null : null;document.querySelector('.msg').textContent='✅ ${done}';t.textContent='You can close this page.';}
      else if(d.state==='ended'){clearInterval(iv);document.querySelector('.msg').textContent='❌ Could not reconnect.';t.textContent='The code may be invalid, expired, or already in use elsewhere.';}
      else if(tries>40){clearInterval(iv);t.textContent='Taking longer than expected. Check back shortly.';}
    }).catch(function(){});
  },1500);
})();
</script>`;

export const qrBody = ({ number, token }) => `
<p class="msg">WhatsApp → Settings → Linked Devices → Link a Device, then scan this code.</p>
<div class="qrbox"><div id="qr"></div></div>
<p class="msg small" id="t">Loading code…</p>
${ACT_FORM}
<a class="back" href="/">← Back</a>
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
<script>
(function(){
  function showActivate(){
    var pb=document.getElementById('pairbox'); if(pb) pb.style.display='none';
    var hw=document.getElementById('howto'); if(hw) hw.style.display='none';
    var qb=document.querySelector('.qrbox'); if(qb) qb.style.display='none';
    document.getElementById('t').textContent='✅ Linked! Your session ID was sent to your own WhatsApp chat. Copy it, then paste it below to start the bot.';
    document.getElementById('actform').style.display='block';
  }
  var box=document.getElementById('qr'), t=document.getElementById('t'), qr=null, last='', done=false;
  function show(text){
    if(!qr){ qr=new QRCode(box,{text:text,width:220,height:220,colorDark:'#000000',colorLight:'#ffffff',correctLevel:QRCode.CorrectLevel.L}); }
    else { qr.makeCode(text); }
  }
  function tick(){
    if(done) return;
    fetch('/status?number=${number}&token=${token}').then(function(r){return r.json()}).then(function(d){
      if(d.state==='pending'){ done=true; showActivate(); return; }
      if(d.state==='online'){
        done=true; box.parentNode.style.display='none';
        t.textContent='✅ Bot is running. You can close this page.';
        return;
      }
      if(d.state==='ended'){
        done=true; box.parentNode.style.display='none';
        t.textContent='This session ended. Go back and try again. If you scanned with a different number than the one you typed, use the matching number.';
        return;
      }
      if(d.qr && d.qr!==last){ last=d.qr; show(d.qr); t.textContent='Scan with WhatsApp. The code refreshes by itself.'; }
    }).catch(function(){});
  }
  tick(); setInterval(tick,2000);
})();
</script>`;
