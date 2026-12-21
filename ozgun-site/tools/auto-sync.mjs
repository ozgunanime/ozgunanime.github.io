#!/usr/bin/env node
/* ---------------------------------------------------------------------------
   ÖZGÜN ANIME — مزامنة تلقائية من يوتيوب (بدون أي API key)

   بيشتغل على GitHub Actions كل نص ساعة: بيقرأ صفحة القناة العامة (تبويب
   الفيديوهات + تبويب الشورتس + RSS للتواريخ)، وبيحدّث data/videos.js:
   فيديوهات جديدة، صور اتغيرت، عناوين، مدد، وعدد المشاهدات — وكمان عدد
   المشتركين في كارت القناة.

   قاعدة أساسية: لو أي حاجة مشيت غلط (يوتيوب رد بشكل مختلف، الشبكة وقعت،
   البيانات اتغيرت لشكل غير متوقع) الملف ما بيتلمسش خالص — ولا فيديو، ولا صورة،
   ولا عدد مشتركين — والبرنامج بيقول السبب في سطر واحد وبيخرج بكود نجاح،
   عشان الـ workflow يكمّل وينشر الموقع زي ما هو بدل ما يقف.
   --------------------------------------------------------------------------- */

import { readFile, writeFile, mkdir, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const DATA = path.join(ROOT, 'data', 'videos.js');
const THUMBS = path.join(ROOT, 'assets', 'thumbs');

const OZGUN_ID = 'UCcb7NrB_30BzDx0xlQ8HmpA';
const ISLAM_ID = 'UCgD-cuXhO6eZkXoUUXpee8A';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SHORT_MAX = 180;                    // ٣ دقايق أو أقل = شورتس
const TRAILER_WORDS = ['تريلر', 'ترايلر', 'إعلان', 'اعلان', 'trailer', 'teaser'];
const EPISODE_WORDS = ['الحلقة', 'حلقة', 'episode', 'ep '];

const notes = { added: [], refreshed: [], channels: [] };
let viewsRead = 0, viewsMissed = 0;
/* thumbnails wait here until the data has passed its checks: a run that fails
   later must leave the repository exactly as it found it. */
const pendingThumbs = new Map();

function log(...a) { console.log(...a); }
/* A failed sync must never stop the site from deploying: it says why in one line,
   writes nothing at all, and exits successfully so the workflow carries on and
   publishes whatever is already in the repo. */
function fail(msg) {
  const line = String(msg == null ? 'unknown error' : msg).split('\n')[0].trim();
  console.error('SKIPPED — ' + line);
  console.error('لم يتم كتابة أي تغيير. الموقع هيفضل زي ما هو.');
  process.exit(0);
}

async function get(url, binary = false) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ar,en;q=0.8' },
  });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return binary ? Buffer.from(await res.arrayBuffer()) : await res.text();
}

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

/* ---------------------------------------------------------------- youtube */

function parseInitialData(html) {
  const m = html.match(/var ytInitialData = (\{.*?\});<\/script>/s);
  if (!m) throw new Error('ytInitialData not found');
  return JSON.parse(m[1]);
}

function collectLockups(node, out = []) {
  if (!node || typeof node !== 'object') return out;
  if (Array.isArray(node)) { for (const v of node) collectLockups(v, out); return out; }
  if (node.lockupViewModel) out.push(node.lockupViewModel);
  if (node.videoRenderer) out.push(node.videoRenderer);
  if (node.gridVideoRenderer) out.push(node.gridVideoRenderer);
  /* The shorts tab does not use any of the renderers above. YouTube moved it to
     shortsLockupViewModel, and while this only knew the old three every short was
     invisible to the sync: no new short ever reached data/videos.js, yet every run
     still ended green because it did refresh view counts. */
  if (node.shortsLockupViewModel) out.push({ __shorts: node.shortsLockupViewModel });
  for (const v of Object.values(node)) collectLockups(v, out);
  return out;
}

function textOf(x) {
  if (!x) return '';
  if (typeof x === 'string') return x;
  if (x.content) return String(x.content);
  if (x.simpleText) return String(x.simpleText);
  if (x.runs) return x.runs.map((r) => r.text || '').join('');
  return '';
}

function durationFromLockup(l) {
  const badges = l?.contentImage?.thumbnailViewModel?.overlays || [];
  for (const o of badges) {
    const arr = o?.thumbnailBottomOverlayViewModel?.badges || [];
    for (const b of arr) {
      const t = b?.thumbnailBadgeViewModel?.text;
      if (t && /^\d{1,2}:\d{2}(:\d{2})?$/.test(t)) return t;
    }
  }
  return null;
}

function viewsFromLockup(l) {
  const rows = l?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
  for (const row of rows) {
    for (const part of row.metadataParts || []) {
      const label = part?.text?.accessibilityLabel || '';
      const m = label.match(/([\d.,]+)\s*views?/i) || String(part?.text?.content || '').match(/([\d.,]+)\s*views?/i);
      if (m) return Number(m[1].replace(/,/g, ''));
    }
  }
  return null;
}

function titleFromLockup(l) {
  return textOf(l?.metadata?.lockupMetadataViewModel?.title).trim();
}

function agoToDate(txt) {
  const m = String(txt || '').match(/(\d+)\s*(second|minute|hour|day|week|month|year)s?\s*ago/i);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2].toLowerCase();
  const ms = { second: 1e3, minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[unit];
  return new Date(Date.now() - n * ms).toISOString().slice(0, 10);
}

function publishedFromLockup(l) {
  const rows = l?.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows || [];
  for (const row of rows) {
    for (const part of row.metadataParts || []) {
      const label = part?.text?.accessibilityLabel || part?.text?.content || '';
      const d = agoToDate(label);
      if (d) return d;
    }
  }
  return null;
}

/* The channel grid abbreviates its numbers and can leave a video out entirely,
   which is how a count could sit still for hours. Every video's own page carries
   an exact "viewCount", in any language, so that is what we read — and the same
   page's details give the length, which the shorts tab never shows. */
const VIDEO_DETAILS = /"videoDetails":\{"videoId":"([^"]+)","title":"((?:[^"\\]|\\.)*)","lengthSeconds":"(\d+)"/;

async function videoMeta(id) {
  const out = { views: null, seconds: null, title: '' };
  try {
    const html = await get(`https://www.youtube.com/watch?v=${id}&hl=en&gl=US`);
    const m = html.match(/"viewCount":"(\d+)"/);
    if (m) out.views = Number(m[1]);
    const d = html.match(VIDEO_DETAILS);
    if (d) { out.title = JSON.parse(`"${d[2]}"`); out.seconds = Number(d[3]); }
    if (out.views === null && /not a bot|unusual traffic|captcha/i.test(html)) throw new Error('YouTube answered with a bot check');
  } catch (err) {
    log(`   ! ${id}: ${String(err && err.message ? err.message : err).slice(0, 90)}`);
  }
  /* a bot check hits the watch page far more often than the shorts page, and the
     shorts page carries the same videoDetails for a short */
  if (out.views === null || out.seconds === null || !out.title) {
    try {
      const html = await get(`https://www.youtube.com/shorts/${id}?hl=en&gl=US`);
      const d = html.match(VIDEO_DETAILS);
      if (d) {
        if (!out.title) out.title = JSON.parse(`"${d[2]}"`);
        if (out.seconds === null) out.seconds = Number(d[3]);
      }
      if (out.views === null) {
        const m = html.match(/"viewCount":"(\d+)"/);
        if (m) out.views = Number(m[1]);
      }
    } catch (err) {
      log(`   ! ${id}: ${String(err && err.message ? err.message : err).slice(0, 90)}`);
    }
  }
  return out;
}

async function channelTab(handle, tab) {
  const html = await get(`https://www.youtube.com/${handle}/${tab}?hl=ar&gl=EG`);
  const data = parseInitialData(html);
  const lockups = collectLockups(data);
  const out = [];
  for (const l of lockups) {
    if (l && l.__shorts) {
      const s = l.__shorts;
      const id = (s.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId)
        || String(s.entityId || '').replace(/^shorts-shelf-item-/, '');
      if (!/^[A-Za-z0-9_-]{11}$/.test(String(id || ''))) continue;
      out.push({
        id,
        title: String(s.overlayMetadata?.primaryText?.content || '').trim(),
        views: null,
        duration: null,
        published: null,
        isShort: true,
      });
      continue;
    }
    const id = l.contentId || l.videoId;
    if (!id || !/^[A-Za-z0-9_-]{11}$/.test(id)) continue;
    out.push({
      id,
      title: titleFromLockup(l),
      views: viewsFromLockup(l),
      duration: durationFromLockup(l),
      published: publishedFromLockup(l),
    });
  }
  return out;
}

function subscribersFromChannelPage(html) {
  /* The channel header renders the numbers as one string with the small icons
     attached inside it — "2113" is 21 subscribers followed by 13 videos, with an
     attachmentRuns entry marking where the first number ends. We split on that
     marker, so we read the header's own count and never a featured-channel card. */
  const i = html.lastIndexOf('"pageHeaderViewModel"');
  if (i < 0) return null;
  const block = html.slice(i, i + 6000);
  const parts = [...block.matchAll(/"content":"([\d.,]+[KMB]?)"/g)];
  for (const p of parts) {
    const raw = p[1];
    const tail = block.slice(p.index, p.index + 400);
    const run = tail.match(/"attachmentRuns":\[\{"startIndex":(\d+)/);
    let num = raw;
    if (run) {
      const cut = Number(run[1]);
      if (cut > 0 && cut < raw.length) num = raw.slice(0, cut);
    }
    if (!/^[\d.,]+[KMB]?$/.test(num)) continue;
    const mult = { K: 1e3, M: 1e6, B: 1e9 }[num.slice(-1)] || 1;
    const value = Math.round(parseFloat(num.replace(/,/g, '')) * mult);
    if (Number.isFinite(value) && value >= 0) return value;
  }
  return null;
}

async function feedItems() {
  const xml = await get(`https://www.youtube.com/feeds/videos.xml?channel_id=${OZGUN_ID}`);
  const out = [];
  const entries = xml.split('<entry>').slice(1);
  for (const e of entries) {
    const id = (e.match(/<yt:videoId>([^<]+)<\/yt:videoId>/) || [])[1];
    if (!id) continue;
    const title = (e.match(/<title>([\s\S]*?)<\/title>/) || [])[1] || '';
    const published = (e.match(/<published>([^<]+)<\/published>/) || [])[1] || '';
    const views = (e.match(/views="(\d+)"/) || [])[1];
    const desc = (e.match(/<media:description>([\s\S]*?)<\/media:description>/) || [])[1] || '';
    out.push({
      id,
      title: title.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").trim(),
      published: published.slice(0, 10),
      views: views ? Number(views) : null,
      desc: desc.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"),
    });
  }
  return out;
}

async function thumbBytes(id) {
  for (const name of ['maxresdefault', 'sddefault', 'hqdefault']) {
    try {
      const buf = await get(`https://i.ytimg.com/vi/${id}/${name}.jpg`, true);
      if (buf.length > 5000) return buf;
    } catch { /* try the next size */ }
  }
  return null;
}

/* ---------------------------------------------------------------- data file */

const toSeconds = (t) => {
  if (!t) return null;
  const parts = String(t).split(':').map(Number);
  if (parts.some(Number.isNaN)) return null;
  return parts.reduce((a, b) => a * 60 + b, 0);
};
const mmss = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

function pickType(title, seconds) {
  const low = title.toLowerCase();
  if (TRAILER_WORDS.some((w) => low.includes(w))) return 'trailer';
  if (seconds !== null && seconds !== undefined) return seconds <= SHORT_MAX ? 'short' : 'episode';
  if (EPISODE_WORDS.some((w) => low.includes(w))) return 'episode';
  return 'short';
}

/* The site falls back to the words before the «|» in a title for the series name,
   but his titles put the hook first and the series last — so the series is named
   here from the series name itself. */
function seriesFor(title) {
  const t = String(title || '');
  if (/death\s*count/i.test(t) || /عداد الموت/.test(t)) return 'death-count';
  return '';
}

function blockSpan(text, id) {
  const i = text.indexOf(`"id": "${id}"`);
  if (i < 0) return null;
  const start = text.lastIndexOf('\n  {', i);
  const end = text.indexOf('\n  },', i);
  if (start < 0 || end < 0) return null;
  return [start, end];
}

function getField(block, name) {
  const m = block.match(new RegExp(`"${name}":\\s*("(?:[^"\\\\]|\\\\.)*"|-?\\d+|null)`));
  return m ? m[1] : null;
}

function setField(block, name, value) {
  return block.replace(new RegExp(`("${name}":\\s*)("(?:[^"\\\\]|\\\\.)*"|-?\\d+|null)`), (m, a) => a + value);
}

const js = (s) => JSON.stringify(s);

function firstLine(t) {
  for (const line of String(t || '').split('\n')) {
    const l = line.trim();
    if (l && !l.startsWith('http')) return l.slice(0, 180);
  }
  return '';
}

/* ---------------------------------------------------------------- main */

async function main() {
  const original = await readFile(DATA, 'utf8');

  log('fetching youtube…');
  const [videosTab, shortsTab, feed] = await Promise.all([
    channelTab('@OzgunAnimeOfficial', 'videos'),
    channelTab('@OzgunAnimeOfficial', 'shorts'),
    feedItems(),
  ]);

  if (!videosTab.length && !shortsTab.length && !feed.length) fail('no videos found on the channel page (markup changed?)');

  const feedById = new Map(feed.map((f) => [f.id, f]));
  const pageById = new Map();
  for (const v of [...videosTab, ...shortsTab]) {
    const prev = pageById.get(v.id);
    pageById.set(v.id, {
      ...prev,
      ...v,
      duration: v.duration || prev?.duration || null,
      views: v.views ?? prev?.views ?? null,
      isShort: shortsTab.some((s) => s.id === v.id) || prev?.isShort || false,
    });
  }

  // subscriber counts from each channel's own header
  /* the header is read in English so the count comes with the word "subscribers"
     next to it; the Arabic pages render it as «مشتركًا» */
  const [ozgunPage, islamPage] = await Promise.all([
    get('https://www.youtube.com/@OzgunAnimeOfficial/videos?hl=en'),
    get('https://www.youtube.com/@IslamMohamedFaraj/about?hl=en'),
  ]);
  const ozgunSubs = subscribersFromChannelPage(ozgunPage);
  const islamSubs = subscribersFromChannelPage(islamPage);
  if (ozgunSubs === null) fail('could not read the ÖZGÜN subscriber count');

  let text = original;
  const known = [...text.matchAll(/"id": "([A-Za-z0-9_-]{11})"/g)].map((m) => m[1]);

  /* --- existing videos: views, title, duration, thumbnail --- */
  for (const id of known) {
    const span = blockSpan(text, id);
    if (!span) continue;
    let block = text.slice(span[0], span[1]);
    const changed = [];
    const page = pageById.get(id);
    const feedItem = feedById.get(id);

    // thumbnail
    const buf = await thumbBytes(id);
    if (buf) {
      const file = path.join(THUMBS, id + '.jpg');
      let same = false;
      try { same = sha(await readFile(file)) === sha(buf); } catch { same = false; }
      if (!same) { pendingThumbs.set(id, buf); changed.push('صورة'); }
    }

    // title (only from RSS, so we never write an auto-translated title)
    if (feedItem?.title) {
      const want = js(feedItem.title);
      if (getField(block, 'title') !== want) { block = setField(block, 'title', want); changed.push('عنوان'); }
    }

    // the video's own page: exact views, and a length when the grid has none
    const meta = await videoMeta(id);
    let views = meta.views;
    if (views === null) {
      viewsMissed++;
      log(`   ! مش قادر أقرأ مشاهدات ${id} — الرقم القديم زي ما هو`);
    } else {
      viewsRead++;
    }
    if (views === null) views = page?.views ?? feedItem?.views ?? null;

    // duration
    const secs = toSeconds(page?.duration) || meta.seconds || null;
    if (secs) {
      const cur = getField(block, 'seconds');
      if (cur === null || (Number(cur) !== secs)) {
        block = setField(block, 'seconds', String(secs));
        block = setField(block, 'duration', js(mmss(secs)));
        changed.push('مدة');
      }
    }

    if (views !== null && views !== undefined) {
      const cur = getField(block, 'views');
      if (cur === null || Number(cur) !== views) { block = setField(block, 'views', String(views)); changed.push('مشاهدات'); }
    }
    await new Promise((r) => setTimeout(r, 150));

    if (changed.length) {
      text = text.slice(0, span[0]) + block + text.slice(span[1]);
      notes.refreshed.push({ id, changed });
    }
  }

  /* --- new videos ---
     Both places a new upload shows up are read: the channel tabs and the RSS feed,
     which lists the last 15 uploads with their dates even when a tab's markup
     changes. A video found in only one of them is still added. */
  const freshIds = [...pageById.keys()];
  for (const f of feed) if (!freshIds.includes(f.id)) freshIds.push(f.id);
  const fresh = freshIds.filter((id) => !known.includes(id));
  if (fresh.length) {
    const made = [];
    for (const id of fresh) {
      const v = pageById.get(id) || {};
      const feedItem = feedById.get(id);
      const meta = await videoMeta(id);
      const title = feedItem?.title || meta.title || v.title || '';
      const secs = toSeconds(v.duration) || meta.seconds || null;
      const entry = {
        id,
        title,
        title_en: '',
        desc: feedItem?.desc || '',
        desc_en: '',
        synopsis: firstLine(feedItem?.desc || ''),
        synopsis_en: '',
        published: feedItem?.published || v.published || new Date().toISOString().slice(0, 10),
        views: meta.views ?? v.views ?? feedItem?.views ?? 0,
        duration: secs ? mmss(secs) : '0:00',
        seconds: secs || 0,
        type: v.isShort ? 'short' : pickType(title, secs),
        series: seriesFor(title),
        episode: null,
        thumb: `assets/thumbs/${id}.jpg`,
        thumbVertical: null,
        url: `https://www.youtube.com/watch?v=${id}`,
      };
      const buf = await thumbBytes(id);
      if (buf) pendingThumbs.set(id, buf);
      made.push(entry);
      notes.added.push(entry);
    }
    /* the file is newest first, so the new ones are sorted the same way before
       they are put above the rest */
    made.sort((a, b) => String(b.published).localeCompare(String(a.published)));
    const blocks = made.map((e) => JSON.stringify(e, null, 2).split('\n').map((l) => '  ' + l).join('\n'));
    const marker = 'window.OZGUN_VIDEOS = [';
    const idx = text.indexOf(marker);
    if (idx < 0) fail('video list marker not found in data/videos.js');
    const at = idx + marker.length;
    text = text.slice(0, at) + '\n' + blocks.join(',\n') + ',' + text.slice(at);
  }

  /* --- channel cards' subscriber counts --- */
  const subsUpdates = [
    { handle: '@OzgunAnimeOfficial', value: ozgunSubs },
    { handle: '@IslamMohamedFaraj', value: islamSubs },
  ];
  for (const u of subsUpdates) {
    if (u.value === null) continue;
    const h = text.indexOf(`"handle": "${u.handle}"`);
    if (h < 0) continue;
    const start = text.lastIndexOf('\n  {', h);
    const end = text.indexOf('\n  },', h);
    if (start < 0 || end < 0) continue;
    let block = text.slice(start, end);
    const cur = getField(block, 'subs');
    if (cur !== null && Number(cur) !== u.value) {
      block = setField(block, 'subs', String(u.value));
      text = text.slice(0, start) + block + text.slice(end);
      notes.channels.push(`${u.handle}: ${cur} → ${u.value}`);
    }
  }

  /* --- never write something broken --- */
  if (text !== original) {
    const stillThere = known.every((id) => text.includes(`"id": "${id}"`));
    const ids = [...text.matchAll(/"id": "([A-Za-z0-9_-]{11})"/g)].length;
    const opens = (text.match(/window\.OZGUN_VIDEOS = \[/) || []).length;
    const closes = (text.match(/\n\];/) || []).length;
    if (!stillThere || ids < known.length || opens !== 1 || closes !== 1) {
      fail('sanity check failed — data/videos.js was NOT written');
    }
    await writeFile(DATA, text);
  }

  /* the data is safe, so the images it points at can land */
  if (pendingThumbs.size) {
    await mkdir(THUMBS, { recursive: true });
    for (const [id, buf] of pendingThumbs) await writeFile(path.join(THUMBS, id + '.jpg'), buf);
    pendingThumbs.clear();
  }

  /* --- report --- */
  log('');
  if (notes.added.length) {
    log(`فيديوهات جديدة اتضافت (${notes.added.length}):`);
    for (const e of notes.added) log(`   + ${e.title.slice(0, 70)}  (${e.type} · ${e.duration})`);
  }
  if (notes.refreshed.length) {
    log(`فيديوهات اتحدّثت (${notes.refreshed.length}):`);
    for (const r of notes.refreshed) log(`   ↻ ${r.id} — ${r.changed.join(' + ')}`);
  }
  if (notes.channels.length) {
    log('كروت القنوات:');
    for (const c of notes.channels) log('   • ' + c);
  }
  log(`المشاهدات: اتقرأت ${viewsRead}، مش قادر أقرأ ${viewsMissed}${viewsMissed ? ' — شوف السطور اللي فوق' : ''}`);
  if (!notes.added.length && !notes.refreshed.length && !notes.channels.length) {
    log('كل حاجة محدّثة — مفيش تغيير.');
  }
}

main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
