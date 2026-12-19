#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
مزامنة قناة ÖZGÜN ANIME مع الموقع.

بيقرأ آخر فيديوهات القناة من RSS بتاع يوتيوب (من غير أي API key)، وبعدين:
  • بيضيف أي فيديو جديد في data/videos.js من غير ما يلمس أي فيديو موجود.
  • بيراجع الفيديوهات القديمة: لو صورة الفيديو اتغيرت على يوتيوب بينزّلها من
    جديد، ولو العنوان أو المدة اتغيروا بيحدّثهم — من غير ما يقرب العنوان أو
    الوصف الإنجليزي اللي انت كاتبه.
  • بينزّل صور الفيديوهات الجديدة في assets/thumbs/ بأعلى دقة.

التشغيل: دبل كليك على sync-youtube.command
أو من الترمنال:  python3 tools/sync_youtube.py
"""

import hashlib
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET

CHANNEL_ID = "UCcb7NrB_30BzDx0xlQ8HmpA"
FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=" + CHANNEL_ID
UA = ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data", "videos.js")
THUMBS = os.path.join(ROOT, "assets", "thumbs")

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "yt": "http://www.youtube.com/xml/schemas/2015",
    "media": "http://search.yahoo.com/mrss/",
}

TRAILER_WORDS = ("تريلر", "ترايلر", "إعلان", "اعلان", "trailer", "teaser")
EPISODE_WORDS = ("الحلقة", "حلقة", "episode", "ep ")
SHORT_MAX_SECONDS = 180          # ٣ دقايق أو أقل = شورتس


# ---------------------------------------------------------------- helpers
def fetch(url, binary=False, timeout=25):
    req = urllib.request.Request(url, headers={"User-Agent": UA,
                                               "Accept-Language": "ar,en;q=0.8"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read()
    return data if binary else data.decode("utf-8", "replace")


def to_seconds(text):
    if not text:
        return None
    text = str(text).strip()
    if text.isdigit():
        return int(text)
    try:
        total = 0
        for part in text.split(":"):
            total = total * 60 + int(part)
        return total
    except ValueError:
        return None


def mmss(seconds):
    return "%d:%02d" % (seconds // 60, seconds % 60)


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


def first_line(text, limit=180):
    for line in (text or "").splitlines():
        line = line.strip()
        if line and not line.startswith("http"):
            return line[:limit]
    return ""


def pick_type(title, seconds):
    """تريلر لو العنوان فيه كلمة تريلر/إعلان، شورتس لو المدة ٣ دقايق أو أقل،
    غير كده حلقة. ولو المدة مش معروفة بنعتمد على العنوان: اللي فيه «الحلقة»
    يبقى حلقة، وأي حاجة تانية تبقى شورتس عشان ما تاخدش مكان الهيرو بالغلط."""
    low = title.lower()
    if any(w in low for w in TRAILER_WORDS):
        return "trailer"
    if seconds is not None:
        return "short" if seconds <= SHORT_MAX_SECONDS else "episode"
    if any(w in low for w in EPISODE_WORDS):
        return "episode"
    return "short"


# ---------------------------------------------------------------- youtube
def read_feed():
    """[(id, title, published, views, description, seconds_or_None)]"""
    root = ET.fromstring(fetch(FEED))
    out = []
    for e in root.findall("atom:entry", NS):
        vid = e.findtext("yt:videoId", default="", namespaces=NS).strip()
        if not vid:
            continue
        title = (e.findtext("atom:title", default="", namespaces=NS) or "").strip()
        published = (e.findtext("atom:published", default="", namespaces=NS) or "")[:10]
        group = e.find("media:group", NS)
        desc, views, secs = "", 0, None
        if group is not None:
            desc = group.findtext("media:description", default="", namespaces=NS) or ""
            stats = group.find("media:statistics", NS)
            if stats is not None:
                try:
                    views = int(stats.get("views") or 0)
                except ValueError:
                    views = 0
            content = group.find("media:content", NS)
            if content is not None and content.get("duration"):
                secs = to_seconds(content.get("duration"))
        out.append((vid, title, published, views, desc, secs))
    return out


def duration_map():
    """id -> مدة (زي 7:01) من صفحة فيديوهات القناة.
    RSS مش بيحط المدة، وصفحة المشاهدة ساعات بتحتاج تسجيل دخول، فبنقرا صفحة
    /videos مرة واحدة ونربط كل مدة بأقرب كود فيديو بعدها."""
    out = {}
    try:
        page = fetch("https://www.youtube.com/channel/" + CHANNEL_ID + "/videos")
    except Exception:
        return out
    ids = [(m.start(), m.group(1)) for m in
           re.finditer(r'"contentId":"([A-Za-z0-9_-]{11})"', page)]
    durs = [(m.start(), m.group(1)) for m in
            re.finditer(r'"text":"([0-9]{1,2}:[0-9]{2}(?::[0-9]{2})?)"', page)]
    for pos, vid in ids:
        before = [(dp, d) for dp, d in durs if dp < pos and pos - dp < 12000]
        if before:
            out.setdefault(vid, before[-1][1])
    return out


def thumb_bytes(video_id):
    for name in ("maxresdefault", "sddefault", "hqdefault"):
        try:
            blob = fetch("https://i.ytimg.com/vi/%s/%s.jpg" % (video_id, name), binary=True)
        except Exception:
            continue
        if len(blob) > 5000:      # يوتيوب بيرجع صورة صغيرة جدًا لو الدقة مش موجودة
            return blob
    return None


def save_thumb(video_id):
    blob = thumb_bytes(video_id)
    if not blob:
        return None
    os.makedirs(THUMBS, exist_ok=True)
    with open(os.path.join(THUMBS, video_id + ".jpg"), "wb") as f:
        f.write(blob)
    return "assets/thumbs/" + video_id + ".jpg"


# ---------------------------------------------------------------- data file
def block_span(text, vid):
    i = text.find('"id": "%s"' % vid)
    if i < 0:
        return None
    start = text.rfind("\n  {", 0, i)
    end = text.find("\n  },", i)
    if start < 0 or end < 0:
        return None
    return start, end


def field(block, name):
    m = re.search(r'"%s":\s*("(?:[^"\\]|\\.)*"|-?\d+|null)' % name, block)
    return m.group(1) if m else None


def set_field(block, name, value):
    return re.sub(r'("%s":\s*)("(?:[^"\\]|\\.)*"|-?\d+|null)' % name,
                  lambda m: m.group(1) + value, block, count=1)


def main():
    print("بقرأ آخر فيديوهات القناة من يوتيوب…")
    try:
        items = read_feed()
    except Exception as e:
        print("مش قادر أوصل لليوتيوب. اتأكد من النت وجرّب تاني.")
        print("   (" + str(e)[:120] + ")")
        return 1

    with open(DATA, encoding="utf-8") as f:
        text = f.read()
    original = text
    known = re.findall(r'"id": "([A-Za-z0-9_-]{11})"', text)
    durations = duration_map()
    by_id = {i[0]: i for i in items}

    refreshed, added = [], []

    # ---- 1) الموجود: صورة / عنوان / مدة
    for vid in known:
        span = block_span(text, vid)
        if not span:
            continue
        block = text[span[0]:span[1]]
        changes = []

        blob = thumb_bytes(vid)
        if blob:
            local_path = os.path.join(THUMBS, vid + ".jpg")
            same = False
            if os.path.exists(local_path):
                with open(local_path, "rb") as f:
                    same = sha(f.read()) == sha(blob)
            if not same:
                os.makedirs(THUMBS, exist_ok=True)
                with open(local_path, "wb") as f:
                    f.write(blob)
                changes.append("صورة")

        feed_item = by_id.get(vid)
        if feed_item and feed_item[1]:
            new_title = json.dumps(feed_item[1], ensure_ascii=False)
            if field(block, "title") != new_title:
                block = set_field(block, "title", new_title)
                changes.append("عنوان")

        secs = to_seconds(durations.get(vid)) or (feed_item[5] if feed_item else None)
        if secs:
            cur = field(block, "seconds")
            if cur is None or (cur.lstrip("-").isdigit() and int(cur) != secs):
                block = set_field(block, "seconds", str(secs))
                block = set_field(block, "duration", json.dumps(mmss(secs)))
                changes.append("مدة")

        if changes:
            text = text[:span[0]] + block + text[span[1]:]
            refreshed.append((vid, changes, block))

    # ---- 2) الجديد
    fresh = [i for i in items if i[0] not in known]
    for vid, title, published, views, desc, feed_secs in fresh:
        secs = feed_secs or to_seconds(durations.get(vid))
        entry = {
            "id": vid,
            "title": title,
            "title_en": "",
            "desc": desc or "",
            "desc_en": "",
            "synopsis": first_line(desc),
            "synopsis_en": "",
            "published": published,
            "views": views,
            "duration": mmss(secs) if secs else "0:00",
            "seconds": secs or 0,
            "type": pick_type(title, secs),
            "series": "",
            "episode": None,
            "thumb": save_thumb(vid) or ("assets/thumbs/" + vid + ".jpg"),
            "thumbVertical": None,
            "url": "https://www.youtube.com/watch?v=" + vid,
        }
        body = json.dumps(entry, ensure_ascii=False, indent=2)
        added.append(("\n".join("  " + line for line in body.splitlines()), entry))

    if added:
        marker = "window.OZGUN_VIDEOS = ["
        idx = text.find(marker)
        if idx < 0:
            print("مش لاقي قائمة الفيديوهات في data/videos.js — مفيش حاجة اتغيرت.")
            return 1
        insert_at = idx + len(marker)
        text = text[:insert_at] + "\n" + ",\n".join(b[0] for b in added) + "," + text[insert_at:]

    # ---- 3) الحفظ والتقرير
    wrote_data = text != original
    if wrote_data:
        with open(DATA + ".bak", "w", encoding="utf-8") as f:
            f.write(original)
        with open(DATA, "w", encoding="utf-8") as f:
            f.write(text)

    print("")
    if added:
        print("فيديوهات جديدة اتضافت (" + str(len(added)) + "):")
        for _, e in added:
            print("   + " + e["title"][:70] + "  (" + e["type"] + " · " + e["duration"] + ")")
    if refreshed:
        print("فيديوهات قديمة اتحدّثت (" + str(len(refreshed)) + "):")
        for vid, changes, block in refreshed:
            m = re.search(r'"title":\s*"((?:[^"\\]|\\.)*)"', block)
            title = m.group(1)[:60] if m else vid
            print("   ↻ " + title + "  —  " + " + ".join(changes))
    if not added and not refreshed:
        print("كل حاجة محدّثة — مفيش فيديو جديد ومفيش صورة أو عنوان أو مدة اتغيروا (" +
              str(len(items)) + " فيديو في آخر تحديث).")
    else:
        print("")
        if wrote_data:
            print("الملف القديم محفوظ في data/videos.js.bak")
        print("افتح الموقع واعمل تحديث للصفحة عشان تشوف التغييرات.")
        if added:
            print("افتكر تضيف العنوان والوصف الإنجليزي للفيديوهات الجديدة.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
