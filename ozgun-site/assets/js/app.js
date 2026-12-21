/* ==========================================================================
   ÖZGÜN ANIME — site script
   Reads window.OZGUN_VIDEOS (data/videos.js) and renders every page.
   No framework, no build step, no server.
   ========================================================================== */
(function () {
  'use strict';

  /* ---------- thumbnails ----------
     Every picture comes from YouTube's own image server, keyed by the video id,
     so a thumbnail he changes on YouTube shows on the site at the next page load
     with no sync and no copy in the repo. maxresdefault is the sharp one; not
     every upload has it, so the error handler below drops to hqdefault, which
     every video has. */
  function ytThumb(id, size) {
    return 'https://i.ytimg.com/vi/' + id + '/' + (size || 'maxresdefault') + '.jpg';
  }
  var V = (window.OZGUN_VIDEOS || []).slice();
  /* A short's 16:9 still is the vertical frame letterboxed between two blurred
     bars, which looks nothing like the rest of the grid. YouTube keeps a real
     portrait frame for every short, so shorts ask for that one. */
  function thumbFor(v) {
    return (v && v.type === 'short' && !v.thumbVertical) ? ytThumb(v.id, 'oar2') : ytThumb(v.id);
  }
  V.forEach(function (v) {
    if (v && v.id) v.thumb = thumbFor(v);
  });
  /* Not every upload has every size. A short whose oardefault is missing would
     land on maxresdefault, and for a vertical upload that one is a grey
     placeholder — oar2 is the portrait frame YouTube keeps for every short, so the
     chain falls oardefault → oar2 → maxresdefault → hqdefault. */
  var THUMB_CHAIN = ['oardefault', 'oar2', 'maxresdefault', 'hqdefault'];
  document.addEventListener('error', function (e) {
    var img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.src) return;
    for (var i = 0; i < THUMB_CHAIN.length - 1; i++) {
      var from = '/' + THUMB_CHAIN[i] + '.jpg';
      if (img.src.indexOf(from) > -1) { img.src = img.src.replace(from, '/' + THUMB_CHAIN[i + 1] + '.jpg'); return; }
    }
  }, true);
  /* ---------- live refresh, on every visit ----------
     The page draws itself instantly from data/videos.js, then asks a public
     YouTube mirror for the channel's newest videos and their current view counts
     and folds them in. Only numbers change, or a video that is genuinely missing
     gets added; the page is redrawn only when something really changed, and never
     while a video is playing. No key, no server, no build step. If the request
     fails, is slow, or answers with something unexpected, nothing happens at all
     and the page stays exactly as data/videos.js describes it. */
  var LIVE_CHANNEL = 'UCcb7NrB_30BzDx0xlQ8HmpA';
  var LIVE_MS = 4000;
  /* Two kinds of source, because neither covers everything on its own: the RSS
     feed lists the last uploads, shorts included, with their titles and dates, but
     no view counts; the mirrors carry the counts and the durations, but only for
     the long videos. Both are asked at once and the answers are merged in order. */
  var LIVE_SOURCES = [
    { kind: 'rss', url: 'https://api.rss2json.com/v1/api.json?rss_url=' + encodeURIComponent('https://www.youtube.com/feeds/videos.xml?channel_id=' + LIVE_CHANNEL) },
    { kind: 'piped', url: 'https://pipedapi.ducks.party/channel/' + LIVE_CHANNEL },
    { kind: 'piped', url: 'https://piped-api.lunar.icu/channel/' + LIVE_CHANNEL },
    { kind: 'invidious', url: 'https://invidious.f5.si/api/v1/channels/' + LIVE_CHANNEL + '/videos?sort_by=newest' }
  ];
  function liveGet(url) {
    return new Promise(function (resolve) {
      var settled = false;
      var ctrl = window.AbortController ? new AbortController() : null;
      function finish(v) { if (settled) return; settled = true; clearTimeout(timer); resolve(v); }
      var timer = setTimeout(function () { try { if (ctrl) ctrl.abort(); } catch (e) {} finish(null); }, LIVE_MS);
      try {
        fetch(url, { signal: ctrl ? ctrl.signal : undefined, credentials: 'omit', cache: 'no-store', mode: 'cors' })
          .then(function (r) { return r.ok ? r.json() : null; })
          .then(function (j) { finish(j); })
          .catch(function () { finish(null); });
      } catch (e) { finish(null); }
    });
  }
  function liveRows(kind, json) {
    var out = [];
    function push(id, title, views, seconds, published, isShort) {
      if (!/^[A-Za-z0-9_-]{11}$/.test(String(id || ''))) return;
      out.push({
        id: id,
        title: title || '',
        views: (views === undefined ? null : views),
        seconds: seconds || 0,
        published: published || '',
        isShort: !!isShort || (seconds ? seconds <= 180 : false)
      });
    }
    if (!json) return out;
    if (kind === 'rss') {
      (json.items || []).forEach(function (it) {
        var link = String(it.link || it.guid || '');
        var m = link.match(/(?:v=|shorts\/|youtu\.be\/)([A-Za-z0-9_-]{11})/);
        var pub = String(it.pubDate || '').slice(0, 10);
        var at = String(it.pubDate || '').replace(' ', 'T');
        if (at && !/[Zz]|[+-]\d\d:?\d\d$/.test(at)) at += 'Z';
        var row = { id: m ? m[1] : '', title: it.title, views: null, seconds: 0, published: pub, at: at, isShort: /\/shorts\//.test(link) };
        if (/^[A-Za-z0-9_-]{11}$/.test(row.id)) out.push(row);
      });
    } else if (kind === 'piped') {
      (json.relatedStreams || []).forEach(function (r) {
        var id = String(r.url || '').split('v=')[1];
        push(id, r.title, r.views, r.duration, r.uploaded ? new Date(r.uploaded).toISOString().slice(0, 10) : '', r.isShort);
      });
    } else {
      (json.videos || []).forEach(function (v) {
        push(v.videoId, v.title, v.viewCount, v.lengthSeconds, v.published ? new Date(v.published * 1000).toISOString().slice(0, 10) : '', v.isShort);
      });
    }
    return out;
  }
  function liveApply(rows) {
    var changed = false;
    rows.forEach(function (r) {
      var known = null;
      for (var i = 0; i < V.length; i++) if (V[i].id === r.id) { known = V[i]; break; }
      if (known) {
        if (r.views !== null && r.views !== undefined) {
          if (Number(known.views) !== r.views || known.viewsUnknown) {
            known.views = r.views;
            known.viewsUnknown = false;
            changed = true;
          }
        }
        if (r.seconds && !known.seconds) { known.seconds = r.seconds; known.duration = durLabel(r.seconds); changed = true; }
        return;
      }
      if (!r.title) return;
      var secs = r.seconds || 0;
      V.push({
        id: r.id,
        title: r.title,
        title_en: '',
        desc: '',
        desc_en: '',
        synopsis: '',
        synopsis_en: '',
        published: r.published || new Date().toISOString().slice(0, 10),
        publishedAt: r.at || '',
        views: r.views || 0,
        viewsUnknown: (r.views === null || r.views === undefined),
        duration: durLabel(secs),
        seconds: secs,
        type: r.isShort ? 'short' : (/تريلر|trailer|teaser/i.test(r.title) ? 'trailer' : 'episode'),
        series: '',
        episode: null,
        thumb: r.isShort ? ytThumb(r.id, 'oardefault') : ytThumb(r.id),
        thumbVertical: null,
        url: 'https://www.youtube.com/watch?v=' + r.id
      });
      changed = true;
    });
    return changed;
  }
  /* The feed knows a new upload before it knows its count, and no public mirror
     will hand over a single video's numbers from a browser. This one does, for a
     short as well as a full video, so it fills in the count for the few entries
     that are still missing one — never for the whole list. */
  var VIEW_SRC = 'https://returnyoutubedislikeapi.com/votes?videoId=';
  var VIEW_MAX = 3;
  function fetchUnknownViews() {
    var need = V.filter(function (v) { return v && v.viewsUnknown; }).slice(0, VIEW_MAX);
    if (!need.length) return Promise.resolve(false);
    return Promise.all(need.map(function (v) {
      return liveGet(VIEW_SRC + encodeURIComponent(v.id)).then(function (j) {
        if (!j || typeof j.viewCount !== 'number' || j.deleted) return false;
        v.views = j.viewCount;
        v.viewsUnknown = false;
        return true;
      });
    })).then(function (res) { return res.indexOf(true) > -1; });
  }
  var LIVE_PROMISE = null;
  function liveFetchAll() {
    if (!LIVE_PROMISE) {
      LIVE_PROMISE = Promise.all(LIVE_SOURCES.map(function (src) {
        return liveGet(src.url).then(function (json) { return liveRows(src.kind, json); });
      })).then(function (all) {
        var changed = false;
        all.forEach(function (rows) { if (rows.length && liveApply(rows)) changed = true; });
        return changed;
      });
    }
    return LIVE_PROMISE;
  }
  /* one pass: the feed first, then the counts it could not supply */
  function liveSync() {
    return liveFetchAll().then(function (changed) {
      return fetchUnknownViews().then(function (more) { return changed || more; });
    });
  }
  function refreshLive() {
    liveSync().then(function (changed) {
      if (!changed) return;
      if (document.body.dataset.page === 'watch') return;
      var y = window.scrollY;
      renderPage();
      applyLang();
      window.scrollTo(0, y);
    });
  }

  var CHANNELS = (window.OZGUN_CHANNELS || []).slice();
  var YT = 'https://www.youtube.com/@OzgunAnimeOfficial';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* ---------- language: Arabic by default, EN switch in the header ----------
     Everything the site says itself lives in EN below, keyed by the Arabic
     string it replaces. Video titles, descriptions and the studio copy from
     YouTube are never in this map, so they stay exactly as they are. */
  var LANG = (function () {
    try { return localStorage.getItem('ozgun:lang') === 'en' ? 'en' : 'ar'; } catch (e) { return 'ar'; }
  })();
  var EN = {
 "الرئيسية": "Home",
 "الحلقات": "Episodes",
 "شورتس": "Shorts",
 "تصفّح": "Browse",
 "قائمتي": "My List",
 "عن القناة": "About",
 "التنقل": "Navigation",
 "التنقل السريع": "Quick navigation",
 "بحث": "Search",
 "تواصل عبر واتساب": "Chat on WhatsApp",
 "واتساب": "WhatsApp",
 "اشترك": "Subscribe",
 "روابط": "Links",
 "يوتيوب": "YouTube",
 "تيك توك": "TikTok",
 "إنستجرام": "Instagram",
 "فيسبوك": "Facebook",
 "في كل تفصيلة حكاية": "In every detail, a story",
 "في كل تفصيلة حكاية — أعمال أنمي أصلية من صناعة وتقديم ÖZGÜN ANIME.": "In every detail, a story. Original anime made and presented by ÖZGÜN ANIME.",
 "ÖZGÜN ANIME — في كل تفصيلة حكاية": "ÖZGÜN ANIME · In every detail, a story",
 "كل الفيديوهات": "All videos",
 "كل الفيديوهات — ÖZGÜN ANIME": "All videos — ÖZGÜN ANIME",
 "عن القناة — ÖZGÜN ANIME": "About the channel — ÖZGÜN ANIME",
 "قائمتي — ÖZGÜN ANIME": "My List — ÖZGÜN ANIME",
 "مشاهدة — ÖZGÜN ANIME": "Watch — ÖZGÜN ANIME",
 "أحدث إصدار": "Latest release",
 "الأحدث": "Newest",
 "الأكثر مشاهدة": "Most watched",
 "قنوات أوزجون": "ÖZGÜN channels",
 "قنواتنا": "Our channels",
 "مشترك": "subscribers",
 "فيديو": "videos",
 "مشاهدة": "views",
 " مليون": "M",
 " ألف": "K",
 "اشترك الآن": "Subscribe now",
 "الكل": "All",
 "تريلرات": "Trailers",
 "تريلر": "Trailer",
 "ابحث في العناوين…": "Search titles…",
 "دوّر على حلقة أو شورت…": "Find an episode or short…",
 "الفيديوهات اللي حفظتها على الجهاز ده": "Videos you saved on this device",
 "أنمي أصلي": "Original anime",
 "وجهة لصناعة وتقديم أعمال الأنمي الأصلية، حيث تتحول الأفكار إلى عوالم، والشخصيات إلى حكايات تستحق أن تُروى.": "A home for original anime, where ideas become worlds and characters become stories worth telling.",
 "ÖZGÜN ANIME": "ÖZGÜN ANIME",
 "ÖZGÜN ANIME بيعمل أعمال أنمي أصلية بالعربي: قصة، شخصيات، ورسم، وتمثيل صوتي. كل عمل بيتعمل من الأول للآخر عندنا، وبيتنشر على قناة اليوتيوب الرسمية.": "ÖZGÜN ANIME makes original anime in Arabic: story, characters, art and voice acting. Every title is made start to finish in-house and released on the official YouTube channel.",
 "الاسم «Özgün» معناه اللي عنده طابع خاص بيه لوحده — وده اللي بنحاول نعمله في كل عمل.": "The name \"Özgün\" means someone with a style of their own, which is what we set out to do in every title.",
 "شغلنا": "Our work",
 "كل فيديو على القناة من صناعتنا إحنا: القصة، والرسم، والتحريك، والصوت. مفيش حاجة منقولة ولا معاد نشرها — كل حلقة وكل شورت بيتعمل عندنا من أول فكرة لآخر فريم.": "Every video on the channel is ours: story, art, animation and sound. Nothing is reposted or reused. Each episode and short is made in-house from first idea to final frame.",
 "المؤسس": "Founder",
 "— المؤسس والرئيس التنفيذي. بيكتب القصص ويرسم الشخصيات ويدير العمل من أول فكرة لحد آخر فريم.": "— Founder & CEO. Writes the stories, draws the characters and runs each project from first idea to final frame.",
 "القناة الشخصية": "Personal channel",
 "تابعنا": "Follow us",
 "حلقات جديدة كل أسبوع": "New episodes every week",
 "اشترك في القناة عشان يوصلك كل جديد أول ما ينزل.": "Subscribe so every new release reaches you first.",
 "اشترك الآن": "Subscribe now",
 "جديد": "New",
 "حلقة": "Episode",
 "حلقة كاملة": "Full episode",
 "شورت": "Short",
 "شاهد الآن": "Watch now",
 "المزيد": "More info",
 "أضف إلى قائمتي": "Add to my list",
 "عرض الكل": "View all",
 "أحدث حلقة": "Latest episode",
 "اشترك في قناة ÖZGÜN ANIME": "Subscribe to ÖZGÜN ANIME",
 "حلقات جديدة كل أسبوع، كن أول من يشاهدها": "New episodes every week. Be the first to watch.",
 "أحدث ما نُشر": "Just published",
 "أفضل ٦": "Top 6",
 "الحلقات الكاملة": "Full episodes",
 "سريع": "Quick",
 "المسلسل": "Series",
 "كل المسلسلات": "All series",
 "مسلسل": "Series",
 "حلقات": "Episodes",
 "حلقات المسلسل": "Episodes",
 "شورتس المسلسل": "Shorts",
 "مفيش فيديوهات في المسلسل ده لسه.": "No videos in this series yet.",
 "مسلسلات القناة": "Series on the channel",
 "حلقات وشورتس المسلسل على قناة ÖZGÜN ANIME.": "The series' episodes and shorts on the ÖZGÜN ANIME channel.",
 "من القناة": "From the channel",
 "ذات صلة": "Related",
 "مفيش نتايج": "No results",
 "جرّب كلمة تانية أو شيل الفلتر.": "Try another word or clear the filter.",
 "الفيديو مش موجود": "Video not found",
 "الرابط قديم أو الفيديو اتشال.": "The link is old or the video was removed.",
 "تصفّح كل الفيديوهات": "Browse all videos",
 "شاهد على يوتيوب": "Watch on YouTube",
 "مشاركة": "Share",
 "اتنسخ": "Copied",
 "في قائمتي": "In my list",
 "قائمتك فاضية": "Your list is empty",
 "اضغط + على أي فيديو وهتلاقيه هنا.": "Tap + on any video and it appears here.",
 "شغّل الفيديو": "Play video",
 "بنجيب الفيديو…": "Loading the video…",
 "فيديو من قناة ÖZGÜN ANIME": "A video from ÖZGÜN ANIME",
 "الفيديو ده لسه مش في لستة الموقع، بس بيتشغّل عادي من يوتيوب.": "This video is not in the site list yet, but it plays fine on YouTube.",
 "مدة الفيديو": "Video length",
 "تشغيل": "Play",
 "إيقاف مؤقت": "Pause",
 "كتم الصوت": "Mute",
 "إلغاء الكتم": "Unmute",
 "مستوى الصوت": "Volume",
 "شاشة كاملة": "Fullscreen",
 "تشغيل الفيديو داخل الصفحة يعمل بعد رفع الموقع على استضافة. عند فتح الملف مباشرة يُفتح الفيديو على يوتيوب في نافذة جديدة.": "In-page playback works once the site is hosted. Opened straight from the file, the video opens on YouTube in a new tab.",
 "ÖZGÜN ANIME — وجهة لصناعة وتقديم أعمال الأنمي الأصلية. شاهد الحلقات والشورتس كاملة.": "ÖZGÜN ANIME — original anime, made and presented in-house. Watch full episodes and shorts.",
 "كل حلقات وشورتس ÖZGÜN ANIME في مكان واحد.": "Every ÖZGÜN ANIME episode and short in one place.",
 "الفيديوهات المحفوظة في قائمتك.": "The videos saved in your list.",
 "شاهد حلقة أو شورت من ÖZGÜN ANIME.": "Watch an episode or a short from ÖZGÜN ANIME.",
 "ÖZGÜN ANIME — وجهة لصناعة وتقديم أعمال الأنمي الأصلية، حيث تتحول الأفكار إلى عوالم، والشخصيات إلى حكايات تستحق أن تُروى.": "ÖZGÜN ANIME — original anime, where ideas become worlds and characters become stories worth telling."
};
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function T(s) { return LANG === 'en' && has(EN, s) ? EN[s] : s; }
  /* video fields: the English versions sit beside the Arabic ones in data/videos.js */
  function vT(v) { return LANG === 'en' && v.title_en ? v.title_en : v.title; }
  function vS(v) { return LANG === 'en' && v.synopsis_en ? v.synopsis_en : (v.synopsis || ''); }
  function vD(v) { return LANG === 'en' && v.desc_en ? v.desc_en : (v.desc || ''); }

  /* ---------- series ----------
     A video belongs to the series named in its title before «|».
     data/videos.js may also carry a `series` slug; when it is missing the slug
     is taken from the title, so a new upload files itself under its own series
     with nothing to edit. */
  var SERIES_WORD = /^\s*(?:أنمي|انمي|أنيمي|anime)\s+/i;
  function titleSeries(title) {
    if (!title) return '';
    var t = String(title), i = t.indexOf('|');
    if (i < 1) return '';
    return t.slice(0, i).replace(SERIES_WORD, '').replace(/\s+/g, ' ').trim();
  }
  function slugify(x) {
    return String(x || '').toLowerCase()
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }
  function seriesKey(v) { return slugify(v.series || titleSeries(v.title) || 'ozgun'); }
  function seriesName(v) {
    return titleSeries(v.title) || (v.series ? String(v.series).replace(/-/g, ' ') : '');
  }
  function seriesNameEn(v) {
    var n = titleSeries(v.title_en);
    if (n) return n;
    var ar = seriesName(v);
    return has(EN, ar) ? EN[ar] : ar;
  }
  var SERIES = (function () {
    var map = {}, list = [];
    V.forEach(function (v) {
      var k = seriesKey(v);
      if (!map[k]) {
        map[k] = { key: k, name: seriesName(v) || 'ÖZGÜN ANIME', name_en: seriesNameEn(v) || 'ÖZGÜN ANIME', items: [] };
        list.push(map[k]);
      }
      map[k].items.push(v);
    });
    list.forEach(function (s) {
      s.episodes = s.items.filter(function (v) { return v.type === 'episode'; });
      s.shorts = s.items.filter(function (v) { return v.type === 'short'; });
    });
    return list;
  })();
  function sName(s) { return LANG === 'en' && s.name_en ? s.name_en : s.name; }
  function seriesByKey(k) {
    return SERIES.filter(function (s) { return s.key === k; })[0] || null;
  }
  function seriesOf(v) { return seriesByKey(seriesKey(v)); }

  var ATTRS = ['aria-label', 'title', 'placeholder', 'alt'];
  var ORIG_TITLE = null, ORIG_DESC = null;

  function applyLang() {
    var root = document.body;
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n, nodes = [];
    while ((n = walker.nextNode())) {
      if (n.parentNode && /^(SCRIPT|STYLE)$/.test(n.parentNode.nodeName)) continue;
      nodes.push(n);
    }
    nodes.forEach(function (node) {
      var raw = node.nodeValue, trimmed = raw.trim();
      if (!trimmed) return;
      if (node.__ar === undefined) {
        if (!has(EN, trimmed)) return;
        var at = raw.indexOf(trimmed);
        node.__ar = trimmed;
        node.__pre = raw.slice(0, at);
        node.__post = raw.slice(at + trimmed.length);
      }
      node.nodeValue = node.__pre + T(node.__ar) + node.__post;
    });
    Array.prototype.forEach.call([root].concat(Array.prototype.slice.call(root.querySelectorAll('*'))), function (el) {
      ATTRS.forEach(function (a) {
        var v = el.getAttribute(a);
        if (v === null) return;
        var store = el.__arAttr || (el.__arAttr = {});
        if (store[a] === undefined) {
          if (!has(EN, v.trim())) return;
          store[a] = v.trim();
        }
        el.setAttribute(a, T(store[a]));
      });
    });
    document.documentElement.lang = LANG;
    document.documentElement.dir = LANG === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('data-lang', LANG);
    if (ORIG_TITLE === null) ORIG_TITLE = document.title;
    document.title = T(ORIG_TITLE);
    var md = document.querySelector('meta[name="description"]');
    if (md) {
      if (ORIG_DESC === null) ORIG_DESC = md.getAttribute('content') || '';
      md.setAttribute('content', T(ORIG_DESC));
    }
    updateLangBtn();
  }

  function updateLangBtn() {
    var b = $('.js-lang');
    if (!b) return;
    if (LANG === 'en') {
      b.textContent = 'AR';
      b.setAttribute('aria-label', 'Switch to Arabic');
      b.setAttribute('title', 'Switch to Arabic');
    } else {
      b.textContent = 'EN';
      b.setAttribute('aria-label', 'English');
      b.setAttribute('title', 'English');
    }
  }

  function toggleLang() {
    LANG = LANG === 'en' ? 'ar' : 'en';
    try { localStorage.setItem('ozgun:lang', LANG); } catch (e) {}
    var y = window.scrollY;
    KB_PHASE = kbNow();   /* keep the hero image on the exact same frame */
    PAR_INIT = false;     /* the hero is rebuilt, so re-attach the parallax */
    renderPage();
    applyLang();
    window.scrollTo(0, y);
  }

  /* ---------- icons ---------- */
  var ICON = {
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>',
    clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3.2 1.9"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>',
    yt: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.5 6.2a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.51A3.02 3.02 0 0 0 .5 6.2C0 8.08 0 12 0 12s0 3.92.5 5.8a3.02 3.02 0 0 0 2.12 2.14c1.88.51 9.38.51 9.38.51s7.5 0 9.38-.51a3.02 3.02 0 0 0 2.12-2.14C24 15.92 24 12 24 12s0-3.92-.5-5.8ZM9.55 15.57V8.43L15.82 12l-6.27 3.57Z"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 10 9-7 9 7v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/></svg>',
    film: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M7 4v16M17 4v16M2 9h5M2 15h5M17 9h5M17 15h5"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    shorts: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="4"/><path d="m10 9 5 3-5 3z"/></svg>',
    list: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
    share: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><path d="M16 6l-4-4-4 4"/><path d="M12 2v13"/></svg>',
    ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/></svg>',
    chev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
    chevDown: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
    tiktok: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.6 5.82A5.6 5.6 0 0 0 15.4 2h-3.1v13.2a2.6 2.6 0 1 1-1.86-2.5V9.5a5.7 5.7 0 1 0 4.96 5.64V8.9a8.7 8.7 0 0 0 4.6 1.35V7.1a5.6 5.6 0 0 1-3.4-1.28Z"/></svg>',
    instagram: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
    facebook: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M14 9h3V6h-3c-2.2 0-4 1.8-4 4v2H8v3h2v7h3v-7h3l1-3h-4V10c0-.6.4-1 1-1Z"/></svg>'
  };

  /* the little brand badge on every video card: the logo itself, small */
  var EMBLEM = '<img class="brand-emblem" src="assets/img/logo-mark.png" alt="" width="600" height="264" decoding="async">';

  /* ---------- formatting ---------- */
  var AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
  function n2(n) { return String(n); }

  function views(n) {
    if (!n) return T('جديد');
    if (LANG === 'en') {
      if (n < 1000) return n + (n === 1 ? ' view' : ' views');
      if (n < 1000000) {
        var ke = n / 1000;
        return (ke < 10 ? ke.toFixed(1) : Math.round(ke)) + 'K views';
      }
      return (n / 1000000).toFixed(1) + 'M views';
    }
    if (n < 1000) return n + ' مشاهدة';
    if (n < 1000000) {
      var k = n / 1000;
      return (k < 10 ? k.toFixed(1) : Math.round(k)) + ' ألف مشاهدة';
    }
    return (n / 1000000).toFixed(1) + ' مليون مشاهدة';
  }
  /* a video that only the live feed knows about has no view count yet: it shows
     no number at all rather than a wrong zero, until a sync or a mirror fills it */
  function viewsLabel(v) {
    if (!v || v.viewsUnknown) return '';
    return shortViews(v.views);
  }
  function shortViews(n) {
    if (!n) return T('جديد');
    if (LANG === 'en') {
      if (n < 1000) return n + (n === 1 ? ' view' : ' views');
      if (n < 1000000) {
        var ks = n / 1000;
        return (ks < 10 ? ks.toFixed(1) : Math.round(ks)) + 'K';
      }
      return (n / 1000000).toFixed(1) + 'M';
    }
    if (n < 1000) return n + ' مشاهدة';
    if (n < 1000000) {
      var k = n / 1000;
      return (k < 10 ? k.toFixed(1) : Math.round(k)) + ' ألف';
    }
    return (n / 1000000).toFixed(1) + ' مليون';
  }
  function durLabel(sec) {
    if (!sec) return '';
    var m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + (s < 10 ? '0' + s : s);
  }
  function durHuman(sec) {
    if (!sec) return '';
    if (LANG === 'en') {
      if (sec >= 3600) { var hh = Math.round(sec / 3600); return hh + (hh === 1 ? ' hour' : ' hours'); }
      if (sec >= 60) return Math.round(sec / 60) + ' min';
      return sec + ' sec';
    }
    if (sec >= 3600) return Math.round(sec / 3600) + ' ساعة';
    if (sec >= 60) return Math.round(sec / 60) + ' د';
    return sec + ' ث';
  }
  function arPlural(n, one, two, few, many) {
    if (n === 1) return one;
    if (n === 2) return two;
    if (n >= 3 && n <= 10) return few.replace('{}', n);
    return many.replace('{}', n);
  }
  function relDate(iso) {
    if (!iso) return '';
    var d;
    if (/[T ]/.test(String(iso))) {
      /* a real moment: the feed's own UTC stamp, kept to the second */
      var t = String(iso).replace(' ', 'T');
      d = new Date(/[Zz]|[+-]\d\d:?\d\d$/.test(t) ? t : t + 'Z');
    } else {
      /* a bare date from data/videos.js: noon local, as before */
      d = new Date(iso + 'T12:00:00');
    }
    var diff = (Date.now() - d.getTime()) / 1000;
    if (LANG === 'en') {
      var ago = function (v, w) { return v + ' ' + w + (v === 1 ? '' : 's') + ' ago'; };
      if (diff < 3600) return ago(Math.max(1, Math.round(diff / 60)), 'minute');
      if (diff < 86400) return ago(Math.round(diff / 3600), 'hour');
      var de = Math.round(diff / 86400);
      if (de < 30) return ago(de, 'day');
      return ago(Math.round(de / 30), 'month');
    }
    if (diff < 3600) {
      var m = Math.max(1, Math.round(diff / 60));
      return 'قبل ' + arPlural(m, 'دقيقة', 'دقيقتين', '{} دقائق', '{} دقيقة');
    }
    if (diff < 86400) {
      var h = Math.round(diff / 3600);
      return 'قبل ' + arPlural(h, 'ساعة', 'ساعتين', '{} ساعات', '{} ساعة');
    }
    var days = Math.round(diff / 86400);
    if (days < 30) return 'قبل ' + arPlural(days, 'يوم', 'يومين', '{} أيام', '{} يومًا');
    var mo = Math.round(days / 30);
    return 'قبل ' + arPlural(mo, 'شهر', 'شهرين', '{} أشهر', '{} شهرًا');
  }
  function year(iso) { return iso ? iso.slice(0, 4) : ''; }
  function typeLabel(v) {
    if (v.type === 'episode') return T('حلقة');
    if (v.type === 'trailer') return T('تريلر');
    return T('شورت');
  }
  function typeChip(v) {
    if (v.type === 'episode') return T('حلقة كاملة');
    if (v.type === 'trailer') return T('تريلر');
    return T('شورت');
  }
  function isNew(v) {
    var d = new Date(v.published + 'T12:00:00').getTime();
    return (Date.now() - d) < 7 * 86400000;
  }

  /* ---------- watchlist ---------- */
  var LS = 'ozgun:list';
  function getList() {
    try { return JSON.parse(localStorage.getItem(LS) || '[]'); } catch (e) { return []; }
  }
  function setList(a) {
    try { localStorage.setItem(LS, JSON.stringify(a)); } catch (e) {}
    document.dispatchEvent(new CustomEvent('ozgun:list'));
  }
  function inList(id) { return getList().indexOf(id) > -1; }
  function toggleList(id) {
    var a = getList(), i = a.indexOf(id);
    if (i > -1) a.splice(i, 1); else a.unshift(id);
    setList(a);
    return i === -1;
  }

  /* ---------- card ---------- */
  function cardHTML(v, opts, idx) {
    opts = opts || {};
    var eager = (idx === undefined || idx < 4) ? '' : ' loading="lazy"';
    var cls = 'card ' + (opts.tall ? 'card--tall' : 'card--wide');
    var img = v.thumbVertical && (opts.tall || v.type === 'short') ? v.thumbVertical : v.thumb;
    var tag = isNew(v) ? '<span class="tag tag-new">' + T('جديد') + '</span>'
      : '<span class="tag">' + typeChip(v) + '</span>';
    var vLabel = viewsLabel(v);
    var meta = '<div class="card-meta">' +
      (vLabel ? '<span class="m">' + (opts.rich ? ICON.eye : '') +
        '<span class="v"' + (opts.rich ? ' data-v="' + (v.views || 0) + '"' : '') + '>' + vLabel + '</span></span>' +
        '<span class="dot"></span>' : '') +
      '<span class="m">' + (opts.rich ? ICON.clock : '') + '<span>' + (durLabel(v.seconds) || relDate(v.publishedAt || v.published)) + '</span></span>' +
      '</div>';
    /* home rows: resting on a card reveals the video's own details over the artwork
       (title, a line of the synopsis, views, date, a watch action). Nothing plays. */
    var details = '';
    if (opts.rich) {
      var snip = String(vS(v) || '').replace(/\s+/g, ' ').trim();
      details = '<div class="card-details">' +
        '<div class="cd-in">' +
          '<h4 class="cd-title">' + esc(vT(v)) + '</h4>' +
          (snip ? '<p class="cd-snip">' + esc(snip) + '</p>' : '') +
          '<div class="cd-chips">' +
            (vLabel ? '<span class="cd-chip">' + vLabel + '</span>' : '') +
            '<span class="cd-chip">' + (v.published ? String(v.published).slice(0, 4) : '') + '</span>' +
            '<span class="cd-chip">' + (durLabel(v.seconds) || relDate(v.published)) + '</span>' +
            '<span class="cd-chip cd-chip-box">HD</span>' +
          '</div>' +
          '<div class="cd-actions">' +
            '<button type="button" class="cd-btn cd-play" data-id="' + v.id + '" aria-label="' + T('شاهد الآن') + '">' + ICON.play + '</button>' +
            '<button type="button" class="cd-btn js-list" data-id="' + v.id + '" aria-label="' + T('أضف إلى قائمتي') + '" aria-pressed="false">' + ICON.plus + '</button>' +
            '<button type="button" class="cd-btn cd-more" aria-label="' + T('المزيد') + '" aria-expanded="false">' + ICON.chevDown + '</button>' +
          '</div>' +
        '</div>' +
      '</div>';
    }
    return '<a class="' + cls + '" href="watch.html?v=' + v.id + '" data-id="' + v.id + '" aria-label="' + esc(vT(v)) + '">' +
      '<div class="card-media">' +
        '<img src="' + img + '" alt=""' + eager + '>' +
        '<div class="card-scrim"></div>' +
        '<div class="card-top">' + EMBLEM + tag + '</div>' +
        details +
      '</div>' +
      '<div class="card-bottom">' +
        '<h3 class="card-title foil">' + esc(vT(v)) + '</h3>' +
        ((v.type === 'episode' || v.type === 'trailer') && vS(v) ? '<p class="card-sub etched">' + esc(vS(v)) + '</p>' : '') +
        meta +
      '</div></a>';
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }


  /* ---------- channels ----------
     A large card per channel, built from 2thar's «قنوات أثر» row: a darkened
     still behind it, the handle pill, the avatar and name, one line of copy,
     the numbers, and a strip of that channel's own thumbnails. The card opens
     the channel on YouTube. A channel with source "site" takes its numbers and
     thumbnails from the site's own videos, so they never go stale. */
  function compactNum(n) {
    n = Number(n) || 0;
    if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 ? 1 : 0) + T(' مليون');
    if (n >= 1000) return (n / 1000).toFixed(n % 1000 ? 1 : 0) + T(' ألف');
    return String(n);
  }
  function channelsHTML() {
    if (!CHANNELS.length) return '';
    var byNewest = V.slice().sort(function (a, b) {
      return String(b.published || '').localeCompare(String(a.published || ''));
    });
    var cards = CHANNELS.map(function (c) {
      var fromSite = c.source === 'site';
      var videos = fromSite ? V.length : (c.videos || 0);
      /* a number in the data file wins (the channel's real total from YouTube);
         otherwise the site's own videos are added up */
      var views = (typeof c.views === 'number' && c.views > 0)
        ? c.views
        : (fromSite ? V.reduce(function (a, v) { return a + (v.views || 0); }, 0) : 0);
      /* only the studio's own card borrows the site's latest thumbnails; any other
         channel shows its own or none, so one channel's videos never appear on another */
      var thumbs = (c.thumbs && c.thumbs.length)
        ? c.thumbs
        : (fromSite ? byNewest.slice(0, 4).map(function (v) { return v.thumb; }) : []);
      var desc = LANG === 'en' ? (c.desc_en || c.desc || '') : (c.desc || '');
      var stats = '';
      if (videos) stats += '<span class="ch-stat">' + compactNum(videos) + ' ' + T('فيديو') + '</span>';
      if (views) stats += '<span class="ch-stat">' + compactNum(views) + ' ' + T('مشاهدة') + '</span>';
      if (c.subs) stats += '<span class="ch-stat">' + compactNum(c.subs) + ' ' + T('مشترك') + '</span>';
      return '<a class="ch-card reveal" href="' + esc(c.url) + '" target="_blank" rel="noopener">' +
        '<span class="ch-bg" style="background-image:url(' + esc(c.cover) + ')"></span>' +
        '<span class="ch-shade"></span>' +
        '<span class="ch-pill"><span class="ch-handle" dir="ltr">' + esc(c.handle) + '</span>' + ICON.ext + '</span>' +
        '<span class="ch-main">' +
          '<span class="ch-id">' +
            '<span class="ch-avatar"><img src="' + esc(c.avatar) + '" alt="" loading="lazy"></span>' +
            '<span class="ch-namewrap">' +
              '<span class="ch-name">' + esc(c.name) + '</span>' +
              '<span class="ch-badge" aria-hidden="true">' + ICON.play + '</span>' +
            '</span>' +
          '</span>' +
          (desc ? '<span class="ch-desc">' + esc(desc) + '</span>' : '') +
          '<span class="ch-row">' +
            '<span class="ch-stats">' + stats + '</span>' +
            '<span class="ch-go" aria-hidden="true">' + ICON.chev + '</span>' +
          '</span>' +
        '</span>' +
        (thumbs.length ? '<span class="ch-thumbs">' + thumbs.slice(0, 4).map(function (t) {
          return '<img src="' + esc(t) + '" alt="" loading="lazy">';
        }).join('') + '</span>' : '') +
      '</a>';
    }).join('');
    return '<section class="channels reveal">' +
      '<header class="rail-head"><div>' +
        '<p class="rail-eyebrow">' + T('قنواتنا') + '</p>' +
        '<h2 class="rail-title">' + T('قنوات أوزجون') + '</h2>' +
      '</div></header>' +
      '<div class="ch-grid">' + cards + '</div>' +
    '</section>';
  }

  /* ---------- rails ---------- */
  function railHTML(cfg) {
    var items = cfg.items.filter(Boolean);
    /* the home rows carry the small icons + count-up numbers; other pages keep the plain meta */
    cfg.rich = document.body.dataset.page === 'home';
    if (!items.length) return '';
    var track;
    if (cfg.ranked) {
      track = items.map(function (v, i) {
        return '<div class="rank-item"><span class="rank-num" aria-hidden="true">' + (i + 1) + '</span>' +
          cardHTML(v, cfg, i) + '</div>';
      }).join('');
    } else {
      track = items.map(function (v, i) { return cardHTML(v, cfg, i); }).join('');
    }
    return '<section class="rail reveal' + (cfg.ranked ? ' ranked' : '') + '">' +
      '<header class="rail-head"><div>' +
        (cfg.eyebrow ? '<p class="rail-eyebrow">' + cfg.eyebrow + '</p>' : '') +
        '<h2 class="rail-title">' + cfg.title + '</h2>' +
      '</div>' +
      (cfg.href ? '<a class="rail-more" href="' + cfg.href + '">' + T('عرض الكل') + ' ' + ICON.chev + '</a>' : '') +
      '</header>' +
      '<div class="rail-track no-scrollbar">' + track + '</div></section>';
  }

  /* ---------- home ---------- */
  /* The hero ken-burns must not jump when the page re-renders (e.g. switching language):
     remember where the animation was and resume from the same frame. */
  var KB_DUR = 46000;
  var KB_PHASE = 0;
  function kbNow() {
    var el = document.querySelector('.hero-kb');
    if (!el || !el.getAnimations) return KB_PHASE;
    var a = el.getAnimations().filter(function (x) { return x.animationName === 'ken-burns'; })[0];
    return a && typeof a.currentTime === 'number' ? a.currentTime : KB_PHASE;
  }
  function kbResume() {
    var el = document.querySelector('.hero-kb');
    if (!el) return;
    el.style.animationDelay = '-' + (KB_PHASE % KB_DUR).toFixed(0) + 'ms';
  }

  /* ---------- hero parallax (image and text separate as you scroll) ---------- */
  var PAR_INIT = false;
  function initHeroParallax() {
    if (PAR_INIT) return;
    var par = document.querySelector('.hero-par');
    var body = document.querySelector('.hero-body');
    if (!par || !body) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    PAR_INIT = true;
    var ticking = false;
    function update() {
      ticking = false;
      var y = Math.min(window.scrollY || window.pageYOffset || 0, window.innerHeight);
      par.style.transform = 'translate3d(0,' + (y * 0.10).toFixed(2) + 'px,0)';
      body.style.transform = 'translate3d(0,' + (y * -0.06).toFixed(2) + 'px,0)';
    }
    function onScroll() {
      if (!ticking) { ticking = true; window.requestAnimationFrame(update); }
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    update();
  }

  function renderHome() {
    var order = {};
    V.forEach(function (v, i) { order[v.id] = i; });
    var byDate = V.slice().sort(function (a, b) {
      if (a.published === b.published) return order[a.id] - order[b.id];
      return a.published < b.published ? 1 : -1;
    });
    var byViews = V.slice().sort(function (a, b) { return b.views - a.views; });
    var episodes = byDate.filter(function (v) { return v.type === 'episode'; });
    var shorts = byDate.filter(function (v) { return v.type === 'short'; });
    /* the cover is always a full episode; a short never takes it, even when the
       short is the newest upload. Only if a channel had no episodes at all does it
       fall back to the newest non-short item. */
    var hero = episodes[0] || byDate.filter(function (v) { return v.type !== 'short'; })[0] || byDate[0];

    var meta = '<div class="hero-meta">' +
      (isNew(hero) ? '<span class="chip" style="border-color:rgba(210,58,68,.7);color:#f3c0c4;background:rgba(176,30,40,.28)">' + T('جديد') + '</span>' : '') +
      [
        '<span class="chip">' + year(hero.published) + '</span>',
        durHuman(hero.seconds) ? '<span>' + durHuman(hero.seconds) + '</span>' : '',
        '<span class="chip">HD</span>',
        viewsLabel(hero) ? '<span>' + views(hero.views) + '</span>' : ''
      ].filter(Boolean).join('<span class="sep">|</span>') +
      '</div>';

    $('#hero').innerHTML =
      '<div class="hero-media">' +
        '<div class="hero-par"><div class="hero-kb">' +
          '<img src="' + hero.thumb + '" alt="" fetchpriority="high">' +
        '</div></div>' +
        '<div class="hero-scrim"></div><div class="hero-top-fade"></div>' +
      '</div>' +
      '<div class="hero-body"><div class="hero-inner">' +
        '<p class="hero-eyebrow">' +
          '<span class="eyebrow-brand">ÖZGÜN ANIME</span><span class="dot">·</span>' +
          '<span class="eyebrow-kind">' + T(hero.type === 'episode' ? 'أحدث حلقة' : 'أحدث إصدار') + '</span></p>' +
        '<h1 class="poster-title foil">' + esc(vT(hero)) + '</h1>' +
        meta +
        (vS(hero) ? '<p class="hero-synopsis">' + esc(vS(hero)) + '</p>' : '') +
        '<div class="hero-actions">' +
          '<a class="btn btn-primary" href="watch.html?v=' + hero.id + '">' + ICON.play + ' ' + T('شاهد الآن') + '</a>' +
          '<button class="btn btn-round js-list" data-id="' + hero.id + '" aria-label="' + T('أضف إلى قائمتي') + '" aria-pressed="false">' + ICON.plus + '</button>' +
          '<a class="btn btn-ghost" href="watch.html?v=' + hero.id + '">' + ICON.info + ' ' + T('المزيد') + '</a>' +
        '</div>' +
      '</div></div>';

    kbResume();
    initHeroParallax();

    var banner =
      '<a class="sub-banner reveal" href="' + YT + '" target="_blank" rel="noopener">' +
        '<span class="sub-icon">' + ICON.yt + '</span>' +
        '<span class="sub-txt">' +
          '<span class="sub-eyebrow">' + T('يوتيوب') + '</span>' +
          '<span class="sub-title">' + T('اشترك في قناة ÖZGÜN ANIME') + '</span>' +
          '<span class="sub-note">' + T('حلقات جديدة كل أسبوع، كن أول من يشاهدها') + '</span>' +
        '</span>' +
        '<span class="btn btn-yt">' + ICON.yt + ' ' + T('اشترك') + '</span>' +
      '</a>';

    var html = '';
    html += railHTML({ eyebrow: T('جديد'), title: T('أحدث ما نُشر'), items: byDate.slice(0, 8), href: 'browse.html?sort=new' });
    html += banner;
    html += railHTML({ eyebrow: T('أفضل ٦'), title: T('الأكثر مشاهدة'), items: byViews.slice(0, 6), ranked: true, href: 'browse.html?sort=views' });
    SERIES.forEach(function (s) {
      var rowItems = s.episodes.length ? s.episodes : s.items;
      var rowTitle = s.episodes.length
        ? (LANG === 'en' ? 'Episodes of ' : 'حلقات ') + sName(s)
        : (LANG === 'en' ? 'Shorts from ' : 'شورتس ') + sName(s);
      html += railHTML({
        eyebrow: T('المسلسل'),
        title: esc(rowTitle),
        items: rowItems,
        href: 'series.html?s=' + encodeURIComponent(s.key)
      });
    });
    html += railHTML({ eyebrow: T('سريع'), title: T('شورتس'), items: shorts, tall: true, href: 'browse.html?type=shorts' });
    html += channelsHTML();

    $('#rails').innerHTML = html;
    syncListButtons();
    initCountUp();
    observeReveal();
  }

  /* ---------- count-up for the rail numbers (home only) ----------
     Runs once per card, when the card first scrolls into view, and only when the
     visitor has not asked for reduced motion. */
  function REDUCE_MOTION() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }
  /* the counter starts at zero, so it must not fall back to the «جديد» label */
  function countText(n) {
    if (n > 0) return shortViews(n);
    return LANG === 'en' ? '0 views' : '0 مشاهدة';
  }
  var COUNT_IO = null;
  function countUp(el) {
    var target = parseFloat(el.dataset.v || '0');
    if (!target || el.dataset.done) return;
    el.dataset.done = '1';
    var dur = 620, t0 = 0;
    function frame(t) {
      if (!t0) t0 = t;
      var p = Math.min(1, (t - t0) / dur);
      el.textContent = countText(Math.round(target * (1 - Math.pow(1 - p, 3))));
      if (p < 1) requestAnimationFrame(frame);
      else el.textContent = shortViews(target);
    }
    requestAnimationFrame(frame);
  }
  function initCountUp() {
    var els = $$('.rail .card-meta .v[data-v]');
    if (!els.length) return;
    if (!('IntersectionObserver' in window) || REDUCE_MOTION()) {
      els.forEach(function (el) { el.textContent = countText(parseFloat(el.dataset.v)); });
      return;
    }
    if (!COUNT_IO) {
      COUNT_IO = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { countUp(en.target); COUNT_IO.unobserve(en.target); }
        });
      }, { threshold: 0.5 });
    }
    els.forEach(function (el) { COUNT_IO.observe(el); });
  }

  /* ---------- the YouTube IFrame API, loaded once when it is first needed ----------
     Nothing on the home page touches it: cards are still images, and the API is
     only fetched on the watch page, at the moment the player is created. */
  var YT_API_CBS = null;
  function withYT(cb) {
    if (window.YT && window.YT.Player) { cb(); return; }
    YT_API_CBS = YT_API_CBS || [];
    YT_API_CBS.push(cb);
    if (document.getElementById('yt-iframe-api')) return;
    var prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = function () {
      if (typeof prev === 'function') { try { prev(); } catch (e) {} }
      var cbs = YT_API_CBS || [];
      YT_API_CBS = [];
      cbs.forEach(function (f) { try { f(); } catch (e) {} });
    };
    var sc = document.createElement('script');
    sc.id = 'yt-iframe-api';
    sc.src = 'https://www.youtube.com/iframe_api';
    document.head.appendChild(sc);
  }

  /* ---------- the watch player ----------
     YouTube's own chrome is switched off (controls=0, fs=0, no annotations, no
     related-video wall) and the site draws its own controls on top of the frame:
     play/pause, a thin progress bar, time, mute and volume, fullscreen. The poster
     stays over the player until YouTube reports that the picture is really
     running, so a click never leaves a black rectangle sitting there. */
  var PCON = {
    vol: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 9.5h3.2L12 5.6a.8.8 0 0 1 1.3.6v11.6a.8.8 0 0 1-1.3.6L7.2 14.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z"/><path d="M16.4 8.6a4.8 4.8 0 0 1 0 6.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/><path d="M18.9 6.1a8.3 8.3 0 0 1 0 11.8" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    mute: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 9.5h3.2L12 5.6a.8.8 0 0 1 1.3.6v11.6a.8.8 0 0 1-1.3.6L7.2 14.5H4a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1Z"/><path d="m16.6 9.4 4.6 5.2M21.2 9.4l-4.6 5.2" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/></svg>',
    fs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9V4h5M20 15v5h-5M15 4h5v5M9 20H4v-5"/></svg>',
    fsExit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 4v5H4M15 20v-5h5M20 9h-5V4M4 15h5v5"/></svg>',
    pause: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 4h3.6v16H7zM13.4 4H17v16h-3.6z"/></svg>'
  };
  function initWatchPlayer(v) {
    var wrap = $('#pwrap');
    if (!wrap) return;
    var stage = $('#pstage'), poster = $('#pveil'), hit = $('#phit'), ui = $('#pui');
    var yt = null, ready = false, started = false, duration = 0, fallback = false,
        tick = null, hideT = null, loadT = null, dragging = false, wantPlay = false;

    function fmt(s) {
      s = Math.max(0, Math.floor(s || 0));
      var m = Math.floor(s / 60), ss = s % 60;
      return m + ':' + (ss < 10 ? '0' : '') + ss;
    }
    function setUI(on) { wrap.classList.toggle('is-ui', !!on); }
    function bumpUI() {
      setUI(true);
      clearTimeout(hideT);
      hideT = setTimeout(function () { if (!wrap.classList.contains('is-paused')) setUI(false); }, 2600);
    }
    function paint() {
      if (!yt || !duration) return;
      var t = 0, lf = 0;
      try { t = yt.getCurrentTime() || 0; } catch (e) {}
      try { lf = yt.getVideoLoadedFraction() || 0; } catch (e) {}
      var pct = Math.max(0, Math.min(100, (t / duration) * 100));
      $('#pcfill').style.width = pct + '%';
      $('#pcknob').style.left = pct + '%';
      $('#pcbuf').style.width = Math.max(pct, lf * 100) + '%';
      $('#pctime').textContent = fmt(t) + ' / ' + fmt(duration);
      $('#pcprog').setAttribute('aria-valuenow', String(Math.round(pct)));
    }
    function setPlaying(p) {
      wrap.classList.toggle('is-paused', !p);
      $('#pcplay').innerHTML = p ? PCON.pause : ICON.play;
      $('#pcplay').setAttribute('aria-label', p ? T('إيقاف مؤقت') : T('تشغيل'));
      if (p) { bumpUI(); paint(); } else { clearTimeout(hideT); setUI(true); }
    }
    function start() {
      if (started) return;
      started = true;
      poster.classList.remove('is-loading');
      poster.classList.add('is-gone');
      wrap.classList.add('is-playing');
      clearInterval(tick);
      tick = setInterval(paint, 250);
    }
    /* If YouTube's API cannot be loaded at all (an extension blocking it, a bad
       connection), the click still has to play the video: the frame falls back to
       a plain embed with YouTube's own controls instead of a dead poster. */
    function fallbackEmbed() {
      if (started || fallback) return;
      fallback = true;
      poster.classList.add('is-gone');
      ui.style.display = 'none';
      hit.style.display = 'none';
      var f = document.createElement('iframe');
      f.src = 'https://www.youtube.com/embed/' + v.id + '?autoplay=1&rel=0&modestbranding=1&playsinline=1';
      f.title = vT(v);
      f.setAttribute('allow', 'accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share');
      f.setAttribute('allowfullscreen', '');
      f.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:0';
      wrap.insertBefore(f, hit);
    }
    function requestPlay() {
      wantPlay = true;
      poster.classList.add('is-loading');
      clearTimeout(loadT);
      loadT = setTimeout(function () {
        if (started) return;
        poster.classList.remove('is-loading');
        if (!yt) fallbackEmbed();
      }, 8000);
      if (!yt) { create(); return; }
      try { yt.playVideo(); } catch (e) {}
    }
    function togglePlay() {
      if (!started) { requestPlay(); return; }
      try {
        if (yt && yt.getPlayerState && yt.getPlayerState() === 1) yt.pauseVideo();
        else if (yt) yt.playVideo();
      } catch (e) {}
    }
    function toggleMute() {
      if (!yt) return;
      var m = true;
      try { m = yt.isMuted(); } catch (e) {}
      try { if (m) { yt.unMute(); yt.setVolume(parseInt($('#pcvol').value, 10) || 100); } else yt.mute(); } catch (e) {}
      $('#pcmute').innerHTML = m ? PCON.vol : PCON.mute;
      $('#pcmute').setAttribute('aria-label', m ? T('كتم الصوت') : T('إلغاء الكتم'));
    }
    function seekRatio(r) {
      r = Math.max(0, Math.min(1, r));
      if (!duration) return;
      $('#pcfill').style.width = (r * 100) + '%';
      $('#pcknob').style.left = (r * 100) + '%';
      $('#pctime').textContent = fmt(r * duration) + ' / ' + fmt(duration);
      if (yt && yt.seekTo) { try { yt.seekTo(r * duration, true); } catch (e) {} }
    }
    function ratioFrom(e) {
      var r = $('#pcprog').getBoundingClientRect();
      return (e.clientX - r.left) / r.width;
    }
    function toggleFs() {
      if (document.fullscreenElement) { document.exitFullscreen(); return; }
      if (wrap.requestFullscreen) wrap.requestFullscreen();
      else if (wrap.webkitRequestFullscreen) wrap.webkitRequestFullscreen();
    }
    function create() {
      if (yt) return;
      withYT(function () {
        if (!stage || yt) return;
        yt = new window.YT.Player(stage, {
          videoId: v.id,
          playerVars: {
            autoplay: 1, controls: 0, modestbranding: 1, rel: 0, iv_load_policy: 3,
            fs: 0, playsinline: 1, disablekb: 1, color: 'white', origin: location.origin
          },
          events: {
            onReady: function (e) {
              ready = true;
              try { duration = e.target.getDuration() || 0; } catch (err) {}
              paint();
              if (wantPlay) { try { e.target.playVideo(); } catch (err) {} }
              else { try { e.target.playVideo(); } catch (err) {} }
            },
            onStateChange: function (e) {
              if (e.data === 1) { start(); setPlaying(true); }
              else if (e.data === 2) setPlaying(false);
              else if (e.data === 3) { if (wantPlay && !started) poster.classList.add('is-loading'); }
              else if (e.data === 0) { setPlaying(false); poster.classList.remove('is-gone'); }
            },
            onError: function () { poster.classList.remove('is-loading'); }
          }
        });
      });
    }

    poster.addEventListener('click', requestPlay);
    poster.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); requestPlay(); }
    });
    hit.addEventListener('click', function () { if (started) togglePlay(); else requestPlay(); });
    hit.addEventListener('dblclick', toggleFs);
    wrap.addEventListener('mousemove', bumpUI);
    wrap.addEventListener('mouseleave', function () { if (!wrap.classList.contains('is-paused')) setUI(false); });
    $('#pcplay').addEventListener('click', togglePlay);
    $('#pcmute').addEventListener('click', toggleMute);
    $('#pcfs').addEventListener('click', toggleFs);
    $('#pcvol').addEventListener('input', function () {
      var val = parseInt(this.value, 10) || 0;
      if (!yt) return;
      try { yt.setVolume(val); if (val > 0) yt.unMute(); else yt.mute(); } catch (e) {}
      $('#pcmute').innerHTML = val > 0 ? PCON.vol : PCON.mute;
    });
    var prog = $('#pcprog');
    prog.addEventListener('pointerdown', function (e) {
      dragging = true;
      try { prog.setPointerCapture(e.pointerId); } catch (err) {}
      seekRatio(ratioFrom(e));
      bumpUI();
    });
    prog.addEventListener('pointermove', function (e) { if (dragging) seekRatio(ratioFrom(e)); });
    prog.addEventListener('pointerup', function (e) { dragging = false; try { prog.releasePointerCapture(e.pointerId); } catch (err) {} });
    prog.addEventListener('keydown', function (e) {
      if (!duration) return;
      if (e.key === 'ArrowRight') { e.preventDefault(); seekRatio((yt.getCurrentTime() + 5) / duration); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); seekRatio((yt.getCurrentTime() - 5) / duration); }
    });
    document.addEventListener('fullscreenchange', function () {
      $('#pcfs').innerHTML = document.fullscreenElement ? PCON.fsExit : PCON.fs;
    });
    document.addEventListener('keydown', function (e) {
      if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
      if (e.target && e.target.closest && e.target.closest('button,a,[role="button"]')) {
        if (e.key === ' ' || e.code === 'Space') return;
      }
      if (e.key === ' ' || e.code === 'Space') { e.preventDefault(); togglePlay(); }
      else if (e.key === 'ArrowRight') { if (yt && duration) seekRatio((yt.getCurrentTime() + 5) / duration); }
      else if (e.key === 'ArrowLeft') { if (yt && duration) seekRatio((yt.getCurrentTime() - 5) / duration); }
      else if (e.key === 'm' || e.key === 'M') toggleMute();
      else if (e.key === 'f' || e.key === 'F') toggleFs();
    });
    create();
  }

  /* ---------- browse ---------- */
  function renderBrowse() {
    var params = new URLSearchParams(location.search);
    var state = {
      type: params.get('type') || 'all',
      sort: params.get('sort') || 'new',
      q: params.get('q') || '',
      series: params.get('s') || 'all'
    };
    var input = $('#q');
    if (input) input.value = state.q;

    var order = {};
    V.forEach(function (v, i) { order[v.id] = i; });
    function apply() {
      var list = V.filter(function (v) {
        if (state.type === 'episodes' && v.type !== 'episode') return false;
        if (state.type === 'shorts' && v.type !== 'short') return false;
        if (state.type === 'trailers' && v.type !== 'trailer') return false;
        if (state.series !== 'all' && seriesKey(v) !== state.series) return false;
        if (state.q) {
          var hay = (v.title + ' ' + (v.desc || '') + ' ' + (v.title_en || '') + ' ' + (v.desc_en || '')).toLowerCase();
          if (hay.indexOf(state.q.toLowerCase()) === -1) return false;
        }
        return true;
      });
      list.sort(function (a, b) {
        if (state.sort === 'views') return b.views - a.views;
        if (a.published === b.published) return order[a.id] - order[b.id];
        return a.published < b.published ? 1 : -1;
      });

      /* name the active filters next to the count, so a click on a pill
         shows a result instead of leaving the page looking untouched */
      var parts = [];
      if (state.type !== 'all') {
        parts.push(T({ episodes: 'الحلقات', shorts: 'شورتس', trailers: 'تريلرات' }[state.type]));
      }
      if (state.series !== 'all') {
        var act = seriesByKey(state.series);
        parts.push((LANG === 'en' ? 'Series: ' : 'مسلسل ') + (act ? sName(act) : state.series));
      }
      $('#count').textContent =
        (LANG === 'en' ? list.length + (list.length === 1 ? ' video' : ' videos') : list.length + ' فيديو') +
        (parts.length ? ' · ' + parts.join(' · ') : '');
      $('#grid').innerHTML = list.length
        ? list.map(function (v, i) { return cardHTML(v, {}, i); }).join('')
        : '<div class="empty"><strong>' + T('مفيش نتايج') + '</strong>' + T('جرّب كلمة تانية أو شيل الفلتر.') + '</div>';

      /* exactly one active chip per group: the sort group (الأحدث / الأكثر مشاهدة)
         and the type group (الكل / الحلقات / شورتس / تريلرات). «كل المسلسلات» is the
         "no series filter" state, so it is never lit: the series group only shows a
         lit chip when the visitor has actually picked a series. */
      $$('.js-type').forEach(function (b) {
        var on = b.dataset.type === state.type;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $$('.js-series').forEach(function (b) {
        var on = state.series !== 'all' && b.dataset.series === state.series;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      $$('.js-sort').forEach(function (b) {
        var on = b.dataset.sort === state.sort;
        b.classList.toggle('is-active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });

      var qs = new URLSearchParams();
      if (state.type !== 'all') qs.set('type', state.type);
      if (state.series !== 'all') qs.set('s', state.series);
      if (state.sort !== 'new') qs.set('sort', state.sort);
      if (state.q) qs.set('q', state.q);
      var s = qs.toString();
      try { history.replaceState(null, '', s ? '?' + s : location.pathname); } catch (e) {}
      syncNav(state.type);
    }

    var seriesPills = $('#series-pills');
    if (seriesPills) {
      seriesPills.hidden = false;
      seriesPills.innerHTML =
        '<button class="pill js-series" data-series="all">' + T('كل المسلسلات') + '</button>' +
        SERIES.map(function (s) {
          return '<button class="pill js-series" data-series="' + s.key + '">' + esc(sName(s)) + '</button>';
        }).join('');
      $$('.js-series', seriesPills).forEach(function (b) {
        b.addEventListener('click', function () { state.series = b.dataset.series; apply(); });
      });
    }

    $$('.js-type').forEach(function (b) {
      b.addEventListener('click', function () { state.type = b.dataset.type; apply(); });
    });
    $$('.js-sort').forEach(function (b) {
      b.addEventListener('click', function () { state.sort = b.dataset.sort; apply(); });
    });
    if (input) {
      input.addEventListener('input', function () { state.q = input.value.trim(); apply(); });
    }
    apply();
  }

  /* ---------- watch ---------- */
  /* A video that was published minutes ago is on the home page through the live
     feed but is not in data/videos.js yet. Opening it must not say "not found":
     the page asks the same live sources first. When none of them answers — which
     is what happens on a network where those public mirrors are blocked — the id
     in the link is still enough, because the id is all YouTube's own player needs.
     So an id the list does not know gets a plain watch page with the real embed
     and a "watch on YouTube" button, and only a link that is not a video id at
     all keeps the old "this link is gone" message. */
  var WATCH_LOOKUP = {};
  var WATCH_TITLE = {};
  var YT_ID = /^[A-Za-z0-9_-]{11}$/;
  /* the one public endpoint that answers with a video's real title for any id,
     without a key and with CORS open to this site */
  function watchTitleFor(id) {
    return liveGet('https://www.youtube.com/oembed?url=' + encodeURIComponent('https://youtu.be/' + id) + '&format=json')
      .then(function (j) { return j && j.title ? String(j.title) : ''; });
  }
  function renderWatchBare(id) {
    var url = 'https://www.youtube.com/watch?v=' + id;
    var title = WATCH_TITLE[id] || T('فيديو من قناة ÖZGÜN ANIME');
    document.title = title + ' — ÖZGÜN ANIME';
    var isLocalFile = location.protocol === 'file:';
    var playerHTML = isLocalFile
      ? '<div class="player-shell"><div class="player-wrap">' +
          '<a class="player-veil is-external" href="' + url + '" target="_blank" rel="noopener" aria-label="' + T('شاهد على يوتيوب') + '">' +
            '<img src="' + ytThumb(id, 'oar2') + '" alt="">' +
            '<span class="play-btn">' + ICON.play + '</span>' +
            '<span class="play-label">' + ICON.yt + ' ' + T('شاهد على يوتيوب') + '</span>' +
          '</a>' +
        '</div></div>'
      : '<div class="player-shell"><div class="player-wrap">' +
          '<iframe src="https://www.youtube.com/embed/' + id + '?rel=0&modestbranding=1&playsinline=1" title="' + esc(title) + '" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe>' +
        '</div></div>';
    $('#watch').innerHTML = playerHTML +
      '<div class="watch-body"><div class="watch-inner">' +
        '<p class="watch-eyebrow">ÖZGÜN ANIME</p>' +
        '<h1 class="watch-title poster-title">' + esc(title) + '</h1>' +
        '<div class="watch-actions">' +
          '<a class="btn btn-primary" href="' + url + '" target="_blank" rel="noopener">' + ICON.yt + ' ' + T('شاهد على يوتيوب') + '</a>' +
          '<a class="btn btn-ghost" href="browse.html">' + T('تصفّح كل الفيديوهات') + '</a>' +
        '</div>' +
        '<p class="player-note">' + T('الفيديو ده لسه مش في لستة الموقع، بس بيتشغّل عادي من يوتيوب.') + '</p>' +
      '</div></div>' +
      (V.length ? '<div style="margin-top:8px">' + railHTML({ eyebrow: T('من القناة'), title: T('ذات صلة'), items: V.slice(0, 10) }) + '</div>' : '');
    if (!WATCH_TITLE[id]) {
      watchTitleFor(id).then(function (t) {
        if (!t) return;
        WATCH_TITLE[id] = t;
        var h = $('.watch-title');
        if (h && document.body.dataset.page === 'watch') {
          h.textContent = t;
          document.title = t + ' — ÖZGÜN ANIME';
        }
      });
    }
    observeReveal();
  }
  function renderWatch() {
    var id = new URLSearchParams(location.search).get('v');
    var v = V.filter(function (x) { return x.id === id; })[0];
    if (!v) {
      if (WATCH_LOOKUP[id] !== 'done') {
        WATCH_LOOKUP[id] = 'pending';
        $('#watch').innerHTML = '<div class="empty" style="padding-top:40vh"><strong>' + T('بنجيب الفيديو…') + '</strong></div>';
        liveSync().then(function () {
          WATCH_LOOKUP[id] = 'done';
          renderPage();
        });
        return;
      }
      if (YT_ID.test(String(id || ''))) { renderWatchBare(id); return; }
      $('#watch').innerHTML = '<div class="empty" style="padding-top:40vh"><strong>' + T('الفيديو مش موجود') + '</strong>' +
        T('الرابط قديم أو الفيديو اتشال.') + ' <a href="browse.html" style="color:var(--gold)">' + T('تصفّح كل الفيديوهات') + '</a></div>';
      return;
    }
    document.title = vT(v) + ' — ÖZGÜN ANIME';

    var badgeNew = isNew(v) ? '<span class="chip" style="border-color:rgba(210,58,68,.7);color:#f3c0c4;background:rgba(176,30,40,.28)">' + T('جديد') + '</span>' : '';
    var actions =
      '<div class="watch-actions">' +
        '<a class="btn btn-primary" href="' + v.url + '" target="_blank" rel="noopener">' + ICON.yt + ' ' + T('شاهد على يوتيوب') + '</a>' +
        '<button class="btn btn-ghost js-list" data-id="' + v.id + '" aria-pressed="false">' + ICON.plus + ' <span>' + T('قائمتي') + '</span></button>' +
        '<button class="btn btn-ghost js-share" data-id="' + v.id + '">' + ICON.share + ' ' + T('مشاركة') + '</button>' +
      '</div>';

    var descText = String(vD(v) || '').trim();
    var descHTML = descText
      ? descText.split(/\n{2,}/).map(function (p) {
          return '<p>' + linkify(esc(p).replace(/\n/g, '<br>')) + '</p>';
        }).join('')
      : '';

    var epList = '';
    var vSeries = seriesOf(v);
    if (vSeries) {
      var eps = vSeries.episodes.slice()
        .sort(function (a, b) { return (a.episode || 0) - (b.episode || 0); });
      if (eps.length) {
        epList = '<div class="ep-list"><h2>' + (LANG === 'en' ? 'Episodes of ' : 'حلقات ') + esc(sName(vSeries)) + '</h2>' +
          eps.map(function (e) {
            return '<a class="ep-row' + (e.id === v.id ? ' is-current' : '') + '" href="watch.html?v=' + e.id + '">' +
              '<span class="ep-num">' + (e.episode || '') + '</span>' +
              '<span class="ep-thumb"><img src="' + e.thumb + '" alt="" loading="lazy"></span>' +
              '<span class="ep-info"><span class="ep-title">' + esc(vT(e)) + '</span>' +
              '<span class="ep-sub">' + durLabel(e.seconds) + ' · ' + shortViews(e.views) + ' · ' + relDate(e.published) + '</span></span>' +
            '</a>';
          }).join('') + '</div>';
      }
    }

    /* A YouTube embed needs an http(s) referer. Opened straight from disk (file://)
       YouTube refuses with "Error 153", so there the poster links out to YouTube
       instead of loading a player that cannot start. */
    var isLocalFile = location.protocol === 'file:';
    var playerHTML = isLocalFile
      ? '<div class="player-shell"><div class="player-wrap">' +
          '<a class="player-veil is-external" href="' + v.url + '" target="_blank" rel="noopener" aria-label="' + T('شاهد على يوتيوب') + '">' +
            '<img src="' + v.thumb + '" alt="">' +
            '<span class="play-btn">' + ICON.play + '</span>' +
            '<span class="play-label">' + ICON.yt + ' ' + T('شاهد على يوتيوب') + '</span>' +
          '</a>' +
        '</div></div>' +
        '<p class="player-note">' + T('تشغيل الفيديو داخل الصفحة يعمل بعد رفع الموقع على استضافة. عند فتح الملف مباشرة يُفتح الفيديو على يوتيوب في نافذة جديدة.') + '</p>'
      : '<div class="player-shell"><div class="player-wrap" id="pwrap">' +
          '<div class="player-stage" id="pstage"></div>' +
          '<div class="player-hit" id="phit"></div>' +
          '<button class="player-poster" id="pveil" type="button" aria-label="' + T('شغّل الفيديو') + '">' +
            '<img src="' + v.thumb + '" alt="">' +
            '<span class="play-btn">' + ICON.play + '</span>' +
            '<span class="player-spin" aria-hidden="true"></span>' +
          '</button>' +
          '<div class="player-ui" id="pui">' +
            '<div class="pc-progress" id="pcprog" role="slider" tabindex="0" aria-label="' + T('مدة الفيديو') + '" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">' +
              '<div class="pc-rail"><div class="pc-buf" id="pcbuf"></div><div class="pc-fill" id="pcfill"></div><div class="pc-knob" id="pcknob"></div></div>' +
            '</div>' +
            '<div class="pc-row">' +
              '<button class="pc-btn" id="pcplay" type="button" aria-label="' + T('تشغيل') + '">' + ICON.play + '</button>' +
              '<button class="pc-btn" id="pcmute" type="button" aria-label="' + T('كتم الصوت') + '">' + PCON.vol + '</button>' +
              '<input class="pc-vol" id="pcvol" type="range" min="0" max="100" value="100" aria-label="' + T('مستوى الصوت') + '">' +
              '<span class="pc-time" id="pctime" dir="ltr">0:00 / 0:00</span>' +
              '<span class="pc-spacer"></span>' +
              '<button class="pc-btn" id="pcfs" type="button" aria-label="' + T('شاشة كاملة') + '">' + PCON.fs + '</button>' +
            '</div>' +
          '</div>' +
        '</div></div>';

    $('#watch').innerHTML =
      playerHTML +
      '<div class="watch-body"><div class="watch-inner">' +
        '<p class="watch-eyebrow">' + (vSeries
          ? '<a href="series.html?s=' + encodeURIComponent(vSeries.key) + '">' + esc(sName(vSeries)) + '</a>'
          : 'ÖZGÜN ANIME') + ' <span style="opacity:.5">·</span> ' +
          typeLabel(v) + (v.episode ? ' ' + v.episode : '') + '</p>' +
        '<h1 class="watch-title poster-title">' + esc(vT(v)) + '</h1>' +
        '<div class="watch-meta">' + badgeNew +
          [
            '<span class="chip">' + year(v.published) + '</span>',
            durHuman(v.seconds) ? '<span>' + durHuman(v.seconds) + '</span>' : '',
            '<span class="chip">HD</span>',
            viewsLabel(v) ? '<span>' + views(v.views) + '</span>' : '',
            '<span>' + relDate(v.publishedAt || v.published) + '</span>'
          ].filter(Boolean).join('<span class="sep">|</span>') +
        '</div>' +
        actions +
        (descHTML ? '<div class="desc-box">' + descHTML + '</div>' : '') +
        epList +
      '</div></div>' +
      '<div style="margin-top:8px">' +
        railHTML({ eyebrow: T('من القناة'), title: T('ذات صلة'), items: V.filter(function (x) { return x.id !== v.id; }).slice(0, 10) }) +
      '</div>';

    initWatchPlayer(v);

    var share = $('.js-share');
    if (share) share.addEventListener('click', function () {
      var url = location.href;
      if (navigator.share) {
        navigator.share({ title: vT(v), url: url }).catch(function () {});
      } else if (navigator.clipboard) {
        navigator.clipboard.writeText(url).then(function () {
          share.innerHTML = ICON.check + ' <span>' + T('اتنسخ') + '</span>';
          setTimeout(function () { share.innerHTML = ICON.share + ' ' + T('مشاركة'); }, 1800);
        });
      }
    });
    syncListButtons();
    observeReveal();
  }

  /* ---------- one series ---------- */
  function renderSeries() {
    /* no ?s= in the link (someone opened series.html directly): show the first
       series instead of an empty page, and rewrite the address to match */
    var key = new URLSearchParams(location.search).get('s') || '';
    var root = $('#series');
    if (!root) return;
    var s = seriesByKey(key);
    if (!s && SERIES.length) {
      s = SERIES[0];
      try { history.replaceState(null, '', '?s=' + encodeURIComponent(s.key)); } catch (e) {}
    }
    if (!s) {
      root.innerHTML = '<div class="empty" style="padding-top:40vh"><strong>' + T('مفيش فيديوهات في المسلسل ده لسه.') + '</strong> ' +
        '<a href="browse.html" style="color:var(--gold)">' + T('تصفّح كل الفيديوهات') + '</a></div>';
      return;
    }
    var name = sName(s);
    document.title = name + ' — ÖZGÜN ANIME';

    function countTxt(n, one, many) { return n + ' ' + T(n === 1 ? one : many); }
    var cover = s.episodes[0] || s.items[0];
    var meta = [];
    if (s.episodes.length) meta.push(countTxt(s.episodes.length, 'حلقة', 'حلقات'));
    if (s.shorts.length) meta.push(countTxt(s.shorts.length, 'شورت', 'شورتس'));

    function section(title, items, sub) {
      return '<header class="page-head page-head--tight">' +
          '<h2 class="page-title">' + title + '</h2>' +
          (sub ? '<p class="page-sub">' + sub + '</p>' : '') +
        '</header>' +
        '<div class="grid">' + items.map(function (v, i) { return cardHTML(v, {}, i); }).join('') + '</div>';
    }

    var epsAsc = s.episodes.slice().sort(function (a, b) { return (a.episode || 0) - (b.episode || 0); });

    root.innerHTML =
      '<section class="series-hero">' +
        '<img src="' + cover.thumb + '" alt="">' +
        '<div class="series-hero-scrim"></div>' +
        '<div class="series-hero-in">' +
          '<p class="series-eyebrow">' + T('المسلسل') +
            (meta.length ? '<span class="dot">·</span>' + meta.join(' <span class="dot">·</span> ') : '') + '</p>' +
          '<h1 class="series-title poster-title foil">' + esc(name) + '</h1>' +
          '<div class="series-actions">' +
            '<a class="btn btn-primary" href="watch.html?v=' + cover.id + '">' + ICON.play + ' ' + T('شاهد الآن') + '</a>' +
            '<a class="btn btn-ghost" href="browse.html?s=' + encodeURIComponent(s.key) + '">' + T('كل الفيديوهات') + '</a>' +
          '</div>' +
        '</div>' +
      '</section>' +
      (s.episodes.length ? section(T('الحلقات'), epsAsc) : '') +
      (s.shorts.length ? section(T('شورتس'), s.shorts) : '');

    syncListButtons();
    observeReveal();
  }

  function linkify(s) {
    return s.replace(/(https?:\/\/[^\s<]+)/g, function (m) {
      return '<a href="' + m + '" target="_blank" rel="noopener">' + m + '</a>';
    });
  }

  /* ---------- my list ---------- */
  function renderList() {
    var ids = getList();
    var items = ids.map(function (id) { return V.filter(function (v) { return v.id === id; })[0]; }).filter(Boolean);
    var grid = $('#grid');
    if (!grid) return;
    if (!items.length) {
      grid.innerHTML = '<div class="empty"><strong>' + T('قائمتك فاضية') + '</strong>' + T('اضغط + على أي فيديو وهتلاقيه هنا.') + '</div>';
      return;
    }
    grid.innerHTML = items.map(function (v, i) { return cardHTML(v, {}, i); }).join('');
  }

  /* ---------- watchlist buttons ---------- */
  function syncListButtons() {
    $$('.js-list').forEach(function (b) {
      var on = inList(b.dataset.id);
      b.classList.toggle('is-in', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      var hasLabel = b.querySelector('span');
      if (hasLabel) hasLabel.textContent = on ? T('في قائمتي') : T('قائمتي');
      if (b.classList.contains('btn-round') || b.classList.contains('cd-btn')) b.innerHTML = on ? ICON.check : ICON.plus;
    });
  }
  document.addEventListener('click', function (e) {
    var play = e.target.closest && e.target.closest('.cd-play');
    if (play) {
      e.preventDefault();
      e.stopPropagation();
      location.href = 'watch.html?v=' + play.dataset.id;
      return;
    }
    var more = e.target.closest && e.target.closest('.cd-more');
    if (more) {
      e.preventDefault();
      e.stopPropagation();
      var card = more.closest('.card');
      if (!card) return;
      var open = card.classList.toggle('is-open');
      more.classList.toggle('is-open', open);
      more.setAttribute('aria-expanded', open ? 'true' : 'false');
      return;
    }
    var b = e.target.closest && e.target.closest('.js-list');
    if (!b) return;
    e.preventDefault();
    toggleList(b.dataset.id);
    syncListButtons();
    if (document.body.dataset.page === 'list') renderList();
  });

  /* ---------- search overlay ---------- */
  function initSearch() {
    var overlay = $('#search');
    if (!overlay) return;
    var input = $('#search-input');
    var results = $('#search-results');

    function open() {
      overlay.classList.add('is-open');
      document.body.style.overflow = 'hidden';
      setTimeout(function () { input.focus(); }, 30);
    }
    function close() {
      overlay.classList.remove('is-open');
      document.body.style.overflow = '';
      input.value = '';
      results.innerHTML = '';
    }
    function run(q) {
      q = q.trim().toLowerCase();
      if (!q) { results.innerHTML = ''; return; }
      var hits = V.filter(function (v) {
        return (v.title + ' ' + (v.desc || '') + ' ' + (v.title_en || '') + ' ' + (v.desc_en || '')).toLowerCase().indexOf(q) > -1;
      }).slice(0, 8);
      results.innerHTML = hits.length ? hits.map(function (v) {
        return '<a class="search-hit" href="watch.html?v=' + v.id + '">' +
          '<img src="' + v.thumb + '" alt="">' +
          '<span><span class="h-title">' + esc(vT(v)) + '</span>' +
          '<span class="h-sub">' + typeLabel(v) + ' · ' + durLabel(v.seconds) + (viewsLabel(v) ? ' · ' + viewsLabel(v) : '') + '</span></span>' +
        '</a>';
      }).join('') : '<div class="search-empty">' + (LANG === 'en'
        ? 'No results for “' + esc(q) + '”'
        : 'مفيش نتايج لـ «' + esc(q) + '»') + '</div>';
    }
    $$('.js-search').forEach(function (b) { b.addEventListener('click', open); });
    $('#search-close').addEventListener('click', close);
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
    input.addEventListener('input', function () { run(input.value); });
    document.addEventListener('keydown', function (e) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); open(); }
      if (e.key === 'Escape') close();
    });
  }

  /* ---------- header + reveal ---------- */
  function initChrome() {
    var header = $('.site-header');
    function onScroll() {
      if (header) header.classList.toggle('is-scrolled', window.scrollY > 24);
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    onScroll();
  }
  var io;
  function observeReveal() {
    if (!('IntersectionObserver' in window)) {
      $$('.reveal').forEach(function (el) { el.classList.add('is-in'); });
      return;
    }
    if (!io) {
      io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); }
        });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.04 });
    }
    $$('.reveal:not(.is-in)').forEach(function (el) { io.observe(el); });
  }

  /* ---------- nav active state ---------- */
  /* follows the page and, on browse, the active type filter */
  function navTarget(type) {
    var page = (location.pathname.split('/').pop() || 'index.html');
    if (!page) page = 'index.html';
    if (page === 'browse.html') {
      if (type === 'shorts') return 'browse.html?type=shorts';
      if (type === 'episodes') return 'browse.html?type=episodes';
      return 'browse.html';
    }
    return page;
  }
  function syncNav(type) {
    var target = navTarget(type);
    $$('.nav a, .bottom-nav a').forEach(function (a) {
      if (a.getAttribute('href') === target) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  /* ---------- boot ---------- */
  function renderPage() {
    var page = document.body.dataset.page;
    if (page === 'home') renderHome();
    if (page === 'browse') renderBrowse();
    if (page === 'watch') renderWatch();
    if (page === 'series') renderSeries();
    if (page === 'list') renderList();
  }

  document.addEventListener('DOMContentLoaded', function () {
    initChrome();
    syncNav();
    initSearch();
    renderPage();
    observeReveal();
    applyLang();
    refreshLive();
    var lb = $('.js-lang');
    if (lb) lb.addEventListener('click', toggleLang);
    document.addEventListener('ozgun:list', syncListButtons);
  });
})();
