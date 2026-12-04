// D-nide cloud backup: sign in to Google Drive and Dropbox and keep one encrypted backup file in each.
// Only the already-encrypted vault (AES-256-GCM) is ever sent. Neither service sees the master password or key.
//
// Google Drive: browser sign-in with the drive.file scope, so D-nide can only see files it created.
//   The access token lasts about an hour and lives only in memory. Afterwards a quick sign-in window opens again.
// Dropbox: sign-in with PKCE and an "App folder" app, so D-nide can only reach Apps/<your app name>.
//   A refresh token is kept on this device so later backups don't need a new sign-in.
(function () {
  'use strict';
  var FILE = 'D-nide backup.dnide';
  var KEY = 'dnide.cloud.';
  var cfg = function () { return window.DNIDE_CLOUD || {}; };
  var redirectUri = function () { return new URL('oauth-callback.html', location.href).href; };

  function load(k) { try { return JSON.parse(localStorage.getItem(KEY + k)) || null; } catch (e) { return null; } }
  function save(k, v) { try { if (v) localStorage.setItem(KEY + k, JSON.stringify(v)); else localStorage.removeItem(KEY + k); } catch (e) {} }
  function b64url(buf) { var s = '', a = new Uint8Array(buf); for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function rand(n) { var a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); }
  function sha256(text) { return crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)).then(b64url); }
  function fail(code) { return new Error(code); }

  // Opens the sign-in window at once (it must happen inside the tap, or the browser blocks it),
  // then points it at the sign-in page. oauth-callback.html sends the result back here.
  function signInWindow(target) {
    var w = window.open('', 'dnide-oauth', 'width=500,height=680');
    if (!w) return Promise.reject(fail('BLOCKED'));
    return Promise.resolve(target).then(function (t) {
      return new Promise(function (resolve, reject) {
        var bc = null, timer = null, finished = false;
        function finish(err, val) {
          if (finished) return; finished = true;
          window.removeEventListener('message', onMsg);
          window.removeEventListener('focus', onFocus);
          if (bc) bc.close();
          clearTimeout(timer);
          if (err) reject(err); else resolve(val);
        }
        function handle(r) {
          if (!r || r.state !== t.state) return;
          if (r.error) finish(fail(r.error === 'access_denied' ? 'CANCELLED' : 'SIGNIN'));
          else finish(null, r);
        }
        function onMsg(e) { if (e.origin === location.origin && e.data && e.data.dnideOAuth) handle(e.data.dnideOAuth); }
        // If the person closes the sign-in window, this page gets focus back with no result.
        function onFocus() { setTimeout(function () { if (!finished && w.closed) finish(fail('CANCELLED')); }, 1500); }
        window.addEventListener('message', onMsg);
        window.addEventListener('focus', onFocus);
        try { bc = new BroadcastChannel('dnide-oauth'); bc.onmessage = function (e) { handle(e.data && e.data.dnideOAuth); }; } catch (e) {}
        timer = setTimeout(function () { finish(fail('CANCELLED')); }, 10 * 60 * 1000);
        w.location.href = t.url;
      });
    }, function (e) { try { w.close(); } catch (x) {} throw e; });
  }

  function check(res) {
    if (res.status === 401) throw fail('AUTH');
    if (!res.ok) throw fail('HTTP');
    return res;
  }

  // ---------------- Google Drive ----------------
  var drive = {
    name: 'Google Drive',
    token: null, exp: 0,
    configured: function () { return !!cfg().googleClientId; },
    status: function () { var s = load('drive'); return s && { email: s.email, last: s.last }; },
    setLast: function (iso) { var s = load('drive'); if (s) { s.last = iso; save('drive', s); } },
    signIn: function (hint) {
      var self = this, state = rand(16);
      var p = new URLSearchParams({ client_id: cfg().googleClientId, redirect_uri: redirectUri(), response_type: 'token', scope: 'https://www.googleapis.com/auth/drive.file', state: state });
      if (hint) p.set('login_hint', hint); else p.set('prompt', 'select_account consent');
      return signInWindow({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + p, state: state }).then(function (r) {
        if (!r.access_token) throw fail('SIGNIN');
        self.token = r.access_token; self.exp = Date.now() + (+r.expires_in || 3600) * 1000;
      });
    },
    // Call inside the tap: opens a sign-in window only if the current token has run out.
    ready: function () {
      if (this.token && Date.now() < this.exp - 60000) return Promise.resolve();
      var s = load('drive');
      return this.signIn(s && s.email);
    },
    api: function (url, opts) {
      var self = this; opts = opts || {};
      opts.headers = Object.assign({ Authorization: 'Bearer ' + this.token }, opts.headers || {});
      return fetch(url, opts).then(function (res) { if (res.status === 401) self.token = null; return check(res); });
    },
    connect: function () {
      var self = this;
      return this.signIn().then(function () {
        return self.api('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)');
      }).then(function (r) { return r.json(); }).then(function (j) {
        var st = { email: (j.user && j.user.emailAddress) || 'Google account', last: null };
        save('drive', st); return st;
      });
    },
    find: function () {
      var q = encodeURIComponent("name='" + FILE + "' and trashed=false");
      return this.api('https://www.googleapis.com/drive/v3/files?q=' + q + '&orderBy=modifiedTime%20desc&pageSize=1&fields=files(id,modifiedTime)')
        .then(function (r) { return r.json(); }).then(function (j) { return (j.files && j.files[0]) || null; });
    },
    upload: function (env) {
      var self = this;
      return this.find().then(function (f) {
        var b = 'dnide' + rand(12);
        var meta = f ? {} : { name: FILE, mimeType: 'application/json' };
        var body = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
          '\r\n--' + b + '\r\nContent-Type: application/json\r\n\r\n' + JSON.stringify(env) + '\r\n--' + b + '--';
        return self.api('https://www.googleapis.com/upload/drive/v3/files' + (f ? '/' + f.id : '') + '?uploadType=multipart&fields=id',
          { method: f ? 'PATCH' : 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: body });
      });
    },
    download: function () {
      var self = this;
      return this.find().then(function (f) {
        if (!f) return null;
        return self.api('https://www.googleapis.com/drive/v3/files/' + f.id + '?alt=media').then(function (r) { return r.json(); });
      });
    },
    disconnect: function () {
      if (this.token) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(this.token), { method: 'POST' }).catch(function () {});
      this.token = null; this.exp = 0; save('drive', null);
    },
  };

  // ---------------- Dropbox ----------------
  var dropbox = {
    name: 'Dropbox',
    token: null, exp: 0,
    configured: function () { return !!cfg().dropboxAppKey; },
    status: function () { var s = load('dropbox'); return s && { email: s.email, last: s.last }; },
    setLast: function (iso) { var s = load('dropbox'); if (s) { s.last = iso; save('dropbox', s); } },
    tokenRequest: function (params) {
      var self = this;
      params.client_id = cfg().dropboxAppKey;
      return fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST', body: new URLSearchParams(params) })
        .then(function (res) { if (res.status === 400 || res.status === 401) throw fail('AUTH'); return check(res).json(); })
        .then(function (t) { self.token = t.access_token; self.exp = Date.now() + (+t.expires_in || 14400) * 1000; return t; });
    },
    ready: function () {
      if (this.token && Date.now() < this.exp - 60000) return Promise.resolve();
      var s = load('dropbox');
      if (!s || !s.refresh) return Promise.reject(fail('AUTH'));
      return this.tokenRequest({ grant_type: 'refresh_token', refresh_token: s.refresh });
    },
    rpc: function (path, arg) {
      var self = this;
      return fetch('https://api.dropboxapi.com/2/' + path, { method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/json' }, body: JSON.stringify(arg === undefined ? null : arg) })
        .then(function (res) { if (res.status === 401) self.token = null; return check(res); });
    },
    connect: function () {
      var self = this, state = rand(16), verifier = rand(48), refresh;
      var target = sha256(verifier).then(function (challenge) {
        var p = new URLSearchParams({ client_id: cfg().dropboxAppKey, response_type: 'code', redirect_uri: redirectUri(), code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline', state: state, force_reapprove: 'true' });
        return { url: 'https://www.dropbox.com/oauth2/authorize?' + p, state: state };
      });
      return signInWindow(target).then(function (r) {
        if (!r.code) throw fail('SIGNIN');
        return self.tokenRequest({ grant_type: 'authorization_code', code: r.code, code_verifier: verifier, redirect_uri: redirectUri() });
      }).then(function (t) {
        refresh = t.refresh_token;
        return self.rpc('users/get_current_account');
      }).then(function (r) { return r.json(); }).then(function (acc) {
        var st = { email: acc.email || 'Dropbox account', last: null };
        save('dropbox', Object.assign({ refresh: refresh }, st)); return st;
      });
    },
    upload: function (env) {
      var self = this;
      return fetch('https://content.dropboxapi.com/2/files/upload', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + this.token, 'Content-Type': 'application/octet-stream', 'Dropbox-API-Arg': JSON.stringify({ path: '/' + FILE, mode: 'overwrite', mute: true }) },
        body: JSON.stringify(env),
      }).then(function (res) { if (res.status === 401) self.token = null; return check(res); });
    },
    download: function () {
      var self = this;
      return fetch('https://content.dropboxapi.com/2/files/download', {
        method: 'POST', headers: { Authorization: 'Bearer ' + this.token, 'Dropbox-API-Arg': JSON.stringify({ path: '/' + FILE }) },
      }).then(function (res) {
        if (res.status === 409) return null; // no backup there yet
        if (res.status === 401) self.token = null;
        return check(res).text().then(function (t) { try { return JSON.parse(t); } catch (e) { return null; } });
      });
    },
    disconnect: function () {
      var self = this;
      (this.token ? Promise.resolve() : this.ready()).then(function () { return self.rpc('auth/token/revoke'); }).catch(function () {});
      setTimeout(function () { self.token = null; self.exp = 0; }, 3000);
      save('dropbox', null);
    },
  };

  function friendly(e, name) {
    switch (e && e.message) {
      case 'BLOCKED': return 'Your browser blocked the ' + name + ' sign-in window. Allow pop-ups for D-nide and try again.';
      case 'CANCELLED': return name + ' sign-in was cancelled.';
      case 'AUTH': return name + ' sign-in has expired. Disconnect and connect it again.';
      case 'SIGNIN': return name + " sign-in didn't finish. Try again.";
      default: return "Couldn't reach " + name + '. Check your connection and try again.';
    }
  }

  // "today, 14:05" or "3 Dec, 14:05"
  function when(iso) {
    if (!iso) return null;
    var d = new Date(iso), t = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? 'today, ' + t : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ', ' + t;
  }

  window.DnideCloud = { drive: drive, dropbox: dropbox, friendly: friendly, when: when };
})();
