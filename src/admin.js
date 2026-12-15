import { initializeApp } from 'firebase/app';
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore, collection, doc, onSnapshot, updateDoc, serverTimestamp,
  arrayUnion, FieldPath, query, orderBy, runTransaction,
} from 'firebase/firestore';
import { firebaseConfig } from './firebase-config.js';

// SHA-256 of the admin Google account emails (lowercase). Kept hashed so the
// address is not published in the repo. Real enforcement belongs in Firestore rules.
const ADMIN_EMAIL_HASHES = [
  '4e11756fd4e99a3b80dc61602104a60dd7590665b7883f8944a953494b542980',
];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const configRef = doc(db, 'ytzConfig', 'linksJson');

const $ = (id) => document.getElementById(id);
const views = {
  login: $('loginView'),
  loading: $('loadingView'),
  dashboard: $('dashboard'),
};

function show(view) {
  Object.entries(views).forEach(([name, el]) => { el.hidden = name !== view; });
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function extractVideoID(url) {
  if (typeof url !== 'string') return null;
  const match = url.match(/^.*(youtu\.be\/|v\/|u\/\w\/|embed\/|shorts\/|watch\?v=|&v=)([^#&?]*).*/);
  return (match && match[2].length === 11) ? match[2] : null;
}

function formatDate(ts) {
  if (!ts?.toDate) return '';
  return ts.toDate().toLocaleString('he-IL', { dateStyle: 'short', timeStyle: 'short' });
}

let toastTimer;
function toast(message, isError = false) {
  const el = $('toast');
  el.textContent = message;
  el.className = `toast${isError ? ' error' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 3500);
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function isAdmin(user) {
  if (!user?.email || !user.emailVerified) return false;
  return ADMIN_EMAIL_HASHES.includes(await sha256Hex(user.email.trim().toLowerCase()));
}

// ---------- Auth ----------

$('signInBtn').addEventListener('click', async () => {
  $('loginError').textContent = '';
  try {
    await signInWithPopup(auth, new GoogleAuthProvider());
  } catch (e) {
    console.error(e);
    const msg = e?.code === 'auth/configuration-not-found' || e?.code === 'auth/operation-not-allowed'
      ? 'התחברות עם Google לא מופעלת בפרויקט Firebase (Authentication → Sign-in method → Google).'
      : `ההתחברות נכשלה: ${e?.code || e?.message || e}`;
    $('loginError').textContent = msg;
  }
});

$('signOutBtn').addEventListener('click', () => signOut(auth));

let unsubscribers = [];
function stopListeners() {
  unsubscribers.forEach((fn) => fn());
  unsubscribers = [];
}

onAuthStateChanged(auth, async (user) => {
  stopListeners();
  $('userBox').hidden = !user;
  $('userEmail').textContent = user?.email || '';
  if (!user) {
    show('login');
    return;
  }
  if (!(await isAdmin(user))) {
    show('login');
    $('loginError').textContent = `לחשבון ${user.email} אין הרשאת ניהול.`;
    return;
  }
  show('dashboard');
  startListeners();
});

// ---------- State ----------

const state = {
  topics: {},          // category -> array of links
  existing: new Map(), // videoId -> category
  requests: [],
  contacts: [],
  videoFilter: 'pending',
  contactFilter: 'open',
  titles: new Map(),   // videoId -> title (cache)
};

function startListeners() {
  loadMetadata();
  unsubscribers.push(onSnapshot(configRef, (snap) => {
    const data = snap.data() || {};
    state.topics = data.topics || data.linksJson?.topics || {};
    state.existing = new Map();
    Object.entries(state.topics).forEach(([cat, links]) => {
      (Array.isArray(links) ? links : []).forEach((link) => {
        const url = typeof link === 'string' ? link : link?.url;
        const id = link?.videoId || extractVideoID(url);
        if (id && !state.existing.has(id)) state.existing.set(id, cat);
      });
    });
    renderVideos();
    renderLibrary();
  }, (e) => showLoadError(e)));

  unsubscribers.push(onSnapshot(
    query(collection(db, 'videoRequests'), orderBy('requestedAt', 'desc')),
    (snap) => {
      state.requests = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderVideos();
    },
    (e) => showLoadError(e),
  ));

  unsubscribers.push(onSnapshot(
    query(collection(db, 'systemContacts'), orderBy('submittedAt', 'desc')),
    (snap) => {
      state.contacts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      renderContacts();
    },
    (e) => showLoadError(e),
  ));
}

function showLoadError(e) {
  console.error(e);
  toast(`שגיאה בטעינת נתונים: ${e?.code || e?.message}`, true);
}

// ---------- Tabs & filters ----------

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $('videosPanel').hidden = tab.dataset.tab !== 'videos';
    $('contactsPanel').hidden = tab.dataset.tab !== 'contacts';
    $('libraryPanel').hidden = tab.dataset.tab !== 'library';
  });
});

function bindFilters(containerId, key, render) {
  $(containerId).addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip) return;
    $(containerId).querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === chip));
    state[key] = chip.dataset.status;
    render();
  });
}
bindFilters('videoFilters', 'videoFilter', () => renderVideos());
bindFilters('contactFilters', 'contactFilter', () => renderContacts());

// ---------- Video requests ----------

const VIDEO_STATUS = { pending: 'ממתינה', approved: 'אושרה', rejected: 'נדחתה' };

function requestVideoId(r) {
  return r.videoId || extractVideoID(r.originalUrl);
}

async function fetchTitle(videoId) {
  if (state.titles.has(videoId)) return state.titles.get(videoId);
  state.titles.set(videoId, '');
  try {
    const res = await fetch(`https://noembed.com/embed?url=https://www.youtube.com/watch?v=${videoId}`);
    const data = await res.json();
    state.titles.set(videoId, data.title || '');
  } catch (e) {
    state.titles.set(videoId, '');
  }
  return state.titles.get(videoId);
}

function categoryOptions(selected) {
  const cats = Object.keys(state.topics).sort((a, b) => a.localeCompare(b, 'he'));
  return [
    '<option value="">בחר קטגוריה...</option>',
    ...cats.map((c) => `<option value="${esc(c)}"${c === selected ? ' selected' : ''}>${esc(c)}</option>`),
    '<option value="__new__">+ קטגוריה חדשה...</option>',
  ].join('');
}

function renderVideos() {
  const pending = state.requests.filter((r) => (r.status || 'pending') === 'pending').length;
  $('videosBadge').textContent = pending;

  const list = state.requests.filter((r) => state.videoFilter === 'all'
    || (r.status || 'pending') === state.videoFilter);
  const container = $('videoList');

  if (list.length === 0) {
    container.innerHTML = '<div class="empty">אין בקשות להצגה.</div>';
    return;
  }

  container.innerHTML = list.map((r) => {
    const vid = requestVideoId(r);
    const status = r.status || 'pending';
    const already = vid && state.existing.get(vid);
    const title = vid ? state.titles.get(vid) : '';
    const thumb = vid ? `https://img.youtube.com/vi/${vid}/mqdefault.jpg` : '';
    const watch = vid ? `https://www.youtube.com/watch?v=${vid}` : r.originalUrl;
    const actions = status === 'pending' ? `
      <div class="actions">
        <select class="cat-select">${categoryOptions(already || '')}</select>
        <input class="new-cat" type="text" placeholder="שם קטגוריה חדשה" hidden />
        <button class="btn primary" data-action="approve">אשר והוסף</button>
        <button class="btn danger-ghost" data-action="reject">דחה</button>
      </div>` : `
      <div class="actions">
        <button class="btn ghost" data-action="reopen">החזר לממתינות</button>
      </div>`;

    return `
      <article class="card video-card" data-id="${esc(r.id)}" data-vid="${esc(vid || '')}">
        <a class="thumb" href="${esc(watch)}" target="_blank" rel="noopener">
          ${thumb ? `<img src="${thumb}" alt="" loading="lazy" />` : '<div class="no-thumb">?</div>'}
        </a>
        <div class="body">
          <div class="row">
            <h3 class="title" data-title-for="${esc(vid || '')}">${esc(title || (vid ? 'טוען כותרת...' : 'קישור לא תקין'))}</h3>
            <span class="status s-${esc(status)}">${esc(VIDEO_STATUS[status] || status)}</span>
          </div>
          <div class="meta">
            <a href="${esc(watch)}" target="_blank" rel="noopener">${esc(r.originalUrl || watch)}</a>
            <span>· ${esc(formatDate(r.requestedAt))}</span>
            ${r.category ? `<span>· קטגוריה: <b>${esc(r.category)}</b></span>` : ''}
          </div>
          ${already && status === 'pending' ? `<div class="warn">הסרטון כבר קיים באתר בקטגוריה "${esc(already)}"</div>` : ''}
          ${actions}
        </div>
      </article>`;
  }).join('');

  list.forEach((r) => {
    const vid = requestVideoId(r);
    if (vid && !state.titles.get(vid)) {
      fetchTitle(vid).then((t) => {
        container.querySelectorAll(`[data-title-for="${vid}"]`).forEach((el) => {
          el.textContent = t || 'סרטון ללא כותרת';
        });
      });
    }
  });
}

$('videoList').addEventListener('change', (e) => {
  if (!e.target.classList.contains('cat-select')) return;
  const input = e.target.parentElement.querySelector('.new-cat');
  input.hidden = e.target.value !== '__new__';
  if (!input.hidden) input.focus();
});

$('videoList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]');
  if (!btn) return;
  const card = btn.closest('.video-card');
  const request = state.requests.find((r) => r.id === card.dataset.id);
  if (!request) return;
  const reqRef = doc(db, 'videoRequests', request.id);

  btn.disabled = true;
  try {
    if (btn.dataset.action === 'approve') {
      const vid = card.dataset.vid;
      if (!vid) throw new Error('קישור יוטיוב לא תקין');
      const select = card.querySelector('.cat-select');
      let category = select.value;
      if (category === '__new__') category = card.querySelector('.new-cat').value.trim();
      if (!category) {
        toast('יש לבחור קטגוריה', true);
        return;
      }
      const title = await fetchTitle(vid);
      const item = { url: `https://www.youtube.com/watch?v=${vid}`, videoId: vid };
      if (title) item.title = title;

      await updateDoc(
        configRef,
        new FieldPath('topics', category), arrayUnion(item),
        'updatedAt', serverTimestamp(),
        'updatedFrom', 'admin',
      );
      await updateDoc(reqRef, {
        status: 'approved', category, reviewedAt: serverTimestamp(),
      });
      toast(`הסרטון נוסף לקטגוריה "${category}"`);
    } else if (btn.dataset.action === 'reject') {
      await updateDoc(reqRef, { status: 'rejected', reviewedAt: serverTimestamp() });
      toast('הבקשה נדחתה');
    } else if (btn.dataset.action === 'reopen') {
      await updateDoc(reqRef, { status: 'pending', reviewedAt: serverTimestamp() });
      toast('הבקשה הוחזרה לממתינות');
    }
  } catch (err) {
    console.error(err);
    toast(`הפעולה נכשלה: ${err?.code || err?.message}`, true);
  } finally {
    btn.disabled = false;
  }
});

// ---------- User contacts ----------

const CONTACT_STATUS = {
  new: 'חדשה', in_progress: 'בטיפול', done: 'טופלה', irrelevant: 'לא רלוונטי',
};

function renderContacts() {
  const open = state.contacts.filter((c) => ['new', 'in_progress'].includes(c.status || 'new')).length;
  $('contactsBadge').textContent = open;

  const f = state.contactFilter;
  const list = state.contacts.filter((c) => {
    const s = c.status || 'new';
    if (f === 'all') return true;
    if (f === 'open') return s === 'new' || s === 'in_progress';
    return s === f;
  });
  const container = $('contactList');

  if (list.length === 0) {
    container.innerHTML = '<div class="empty">אין פניות להצגה.</div>';
    return;
  }

  container.innerHTML = list.map((c) => {
    const status = c.status || 'new';
    const buttons = Object.entries(CONTACT_STATUS).map(([key, label]) => `
      <button class="chip small${key === status ? ' active' : ''}" data-set-status="${key}">${label}</button>`).join('');
    return `
      <article class="card contact-card" data-id="${esc(c.id)}">
        <div class="row">
          <div class="meta">
            ${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : 'ללא אימייל'}
            <span>· ${esc(formatDate(c.submittedAt))}</span>
          </div>
          <span class="status s-${esc(status)}">${esc(CONTACT_STATUS[status] || status)}</span>
        </div>
        <p class="message">${esc(c.message)}</p>
        ${c.screenshotUrl ? `<a class="shot" href="${esc(c.screenshotUrl)}" target="_blank" rel="noopener"><img src="${esc(c.screenshotUrl)}" alt="צילום מסך" loading="lazy" /></a>` : ''}
        <div class="status-buttons">${buttons}</div>
        <div class="note-row">
          <input class="note" type="text" placeholder="הערה פנימית (לא נשלחת למשתמש)" value="${esc(c.adminNote || '')}" />
          <button class="btn ghost" data-action="save-note">שמור הערה</button>
        </div>
      </article>`;
  }).join('');
}

$('contactList').addEventListener('click', async (e) => {
  const card = e.target.closest('.contact-card');
  if (!card) return;
  const ref = doc(db, 'systemContacts', card.dataset.id);
  const statusBtn = e.target.closest('[data-set-status]');
  const noteBtn = e.target.closest('[data-action="save-note"]');
  try {
    if (statusBtn) {
      await updateDoc(ref, { status: statusBtn.dataset.setStatus, updatedAt: serverTimestamp() });
      toast(`סומן כ"${CONTACT_STATUS[statusBtn.dataset.setStatus]}"`);
    } else if (noteBtn) {
      await updateDoc(ref, { adminNote: card.querySelector('.note').value.trim(), updatedAt: serverTimestamp() });
      toast('ההערה נשמרה');
    }
  } catch (err) {
    console.error(err);
    toast(`הפעולה נכשלה: ${err?.code || err?.message}`, true);
  }
});

// ---------- Videos on the site (delete) ----------

let siteTitles = {};
async function loadMetadata() {
  try {
    const res = await fetch('/videos_metadata.json', { cache: 'no-store' });
    if (res.ok) siteTitles = await res.json();
  } catch (e) { /* titles are optional */ }
  renderLibrary();
}

function linkInfo(link) {
  const url = typeof link === 'string' ? link : link?.url;
  const id = link?.videoId || extractVideoID(url);
  return { url, id, title: (id && siteTitles[id]) || link?.title || '' };
}

let libraryQuery = '';
let libraryCategory = '';

$('librarySearch').addEventListener('input', (e) => {
  libraryQuery = e.target.value.trim().toLowerCase();
  renderLibrary();
});
$('libraryCategory').addEventListener('change', (e) => {
  libraryCategory = e.target.value;
  renderLibrary();
});

function renderLibrary() {
  const cats = Object.keys(state.topics).sort((a, b) => a.localeCompare(b, 'he'));
  let total = 0;
  cats.forEach((c) => { total += (state.topics[c] || []).length; });
  $('libraryBadge').textContent = total;

  if (libraryCategory && !cats.includes(libraryCategory)) libraryCategory = '';
  $('libraryCategory').innerHTML = ['<option value="">כל הקטגוריות</option>',
    ...cats.map((c) => `<option value="${esc(c)}"${c === libraryCategory ? ' selected' : ''}>${esc(c)} (${(state.topics[c] || []).length})</option>`),
  ].join('');

  const sections = (libraryCategory ? [libraryCategory] : cats).map((cat) => {
    const links = Array.isArray(state.topics[cat]) ? state.topics[cat] : [];
    const items = links.map((link, index) => ({ ...linkInfo(link), index }))
      .filter((v) => !libraryQuery
        || v.title.toLowerCase().includes(libraryQuery)
        || (v.url || '').toLowerCase().includes(libraryQuery)
        || (v.id || '').toLowerCase().includes(libraryQuery));
    if (items.length === 0 && libraryQuery) return '';
    const rows = items.map((v) => `
      <div class="lib-item" data-cat="${esc(cat)}" data-index="${v.index}" data-vid="${esc(v.id || '')}" data-url="${esc(v.url || '')}">
        ${v.id ? `<a href="https://www.youtube.com/watch?v=${esc(v.id)}" target="_blank" rel="noopener"><img src="https://img.youtube.com/vi/${esc(v.id)}/default.jpg" alt="" loading="lazy" /></a>` : '<div class="no-thumb small">?</div>'}
        <div class="lib-text">
          <div class="lib-title">${esc(v.title || 'סרטון')}</div>
          <a class="lib-url" href="${esc(v.url || '')}" target="_blank" rel="noopener">${esc(v.url || '')}</a>
        </div>
        <button class="btn danger-ghost" data-action="delete-video">מחק</button>
      </div>`).join('');
    return `
      <section class="card lib-cat">
        <h3>${esc(cat)} <span class="muted">(${links.length})</span></h3>
        ${rows || '<div class="empty small">אין סרטונים בקטגוריה.</div>'}
      </section>`;
  }).join('');

  $('libraryList').innerHTML = sections || '<div class="empty">לא נמצאו סרטונים.</div>';
}

$('libraryList').addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-action="delete-video"]');
  if (!btn) return;
  const row = btn.closest('.lib-item');
  const { cat, vid, url } = row.dataset;
  const title = row.querySelector('.lib-title').textContent;
  if (!window.confirm(`למחוק את "${title}" מהקטגוריה "${cat}"?`)) return;

  btn.disabled = true;
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(configRef);
      const data = snap.data() || {};
      const links = Array.isArray(data.topics?.[cat]) ? data.topics[cat] : [];
      // Match by video id (or exact url) rather than index, in case the list changed meanwhile.
      const next = links.filter((link) => {
        const info = linkInfo(link);
        return vid ? info.id !== vid : info.url !== url;
      });
      if (next.length === links.length) throw new Error('הסרטון כבר לא נמצא בקטגוריה');
      tx.update(
        configRef,
        new FieldPath('topics', cat), next,
        'updatedAt', serverTimestamp(),
        'updatedFrom', 'admin',
      );
    });
    toast('הסרטון נמחק מהאתר');
  } catch (err) {
    console.error(err);
    toast(`המחיקה נכשלה: ${err?.code || err?.message}`, true);
    btn.disabled = false;
  }
});
