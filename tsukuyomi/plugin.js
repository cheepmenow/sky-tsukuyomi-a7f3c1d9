(function () {
    'use strict';

    /**
     * Tsukuyomi (https://tsukuyomi.tv) provider for SkyStream (Sky Gen 2).
     *
     * The site is a React SPA, so instead of scraping HTML this plugin talks
     * directly to its public JSON API:
     *   /api/library/media/{trending,recently-updated,popular,top-rated,top-upcoming}
     *   /api/library/media/search?q=&page=
     *   /api/library/media/by-slug/<slug>
     *   /api/miruro/all-sources?anilistId=&episode=
     *   /api/miruro-hls?ref=&url=          (HLS proxy used by the site player)
     *
     * Implements: getHome(cb), search(query, page, cb), load(url, cb),
     * loadStreams(url, cb).
     */

    var BASE = (manifest && manifest.baseUrl ? String(manifest.baseUrl) : 'https://tsukuyomi.tv').replace(/\/+$/, '');
    var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
    var PLACEHOLDER = 'https://placehold.co/400x600.png?text=Tsukuyomi';

    // Hosts the site itself blacklists (dead / constantly failing servers).
    var BAD_HLS = ['mewstream.buzz', 'watching.onl', 'fxpy7'];
    var BAD_EMBED = ['playmogo', 'fast4speed', 'tools.', 'bysekoze', 'mp4upload',
        'animegg', 'kwik.cx', 'kwik', 'otakuvid', 'otakuplayer'];

    // ---------------------------------------------------------------- helpers

    function abs(p) {
        if (!p) return '';
        if (/^https?:\/\//i.test(p)) return p;
        return BASE + (p.charAt(0) === '/' ? '' : '/') + p;
    }

    function origin(u) {
        var m = /^(https?:\/\/[^\/]+)/i.exec(String(u || ''));
        return m ? m[1] : BASE;
    }

    function hostname(u) {
        try { return new URL(String(u)).hostname.toLowerCase(); } catch (e) { return ''; }
    }

    function parseJson(t) {
        try { return JSON.parse(String(t || '')); } catch (e) { return null; }
    }

    function stripTags(s) {
        if (!s) return '';
        return String(s).replace(/<[^>]*>/g, ' ').replace(/&amp;/gi, '&')
            .replace(/&#039;|&#x27;/gi, "'").replace(/&quot;/gi, '"')
            .replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
    }

    /**
     * Native http_get with a fetch() fallback for plain Node test harnesses.
     */
    function getText(url, headers) {
        return new Promise(function (resolve) {
            var h = { 'User-Agent': UA, 'Referer': BASE + '/', 'Accept': 'application/json' }, k;
            for (k in (headers || {})) {
                if (Object.prototype.hasOwnProperty.call(headers, k)) h[k] = headers[k];
            }
            var done = false;
            function finish(b) {
                if (done) return;
                done = true;
                resolve(b === null || b === undefined ? '' : String(b));
            }
            try {
                if (typeof http_get === 'function') {
                    var ret = http_get(url, h, function (r) {
                        finish(r && r.body !== undefined ? r.body : (typeof r === 'string' ? r : ''));
                    });
                    if (ret && typeof ret.then === 'function') {
                        ret.then(function (r) {
                            finish(r && r.body !== undefined ? r.body : (typeof r === 'string' ? r : ''));
                        }).catch(function () { finish(''); });
                    } else if (ret && ret.body !== undefined) {
                        finish(ret.body);
                    }
                } else if (typeof fetch === 'function') {
                    fetch(url, { headers: h }).then(function (r) {
                        return r.text();
                    }).then(finish).catch(function () { finish(''); });
                } else {
                    finish('');
                }
            } catch (e) {
                finish('');
            }
        });
    }

    async function getJSON(url, headers) {
        return parseJson(await getText(url, headers));
    }

    function pickTitle(t) {
        if (typeof t === 'string') return t;
        if (!t) return 'Untitled';
        return t.english || t.romaji || t.native || 'Untitled';
    }

    function posterOf(m) {
        var c = (m && m.coverImage) || {};
        return c.extraLarge || c.large || c.medium ||
            (m && (m.bannerImage || m.backgroundImage)) || PLACEHOLDER;
    }

    function statusOf(s) {
        if (s === 'FINISHED') return 'finished';
        if (s === 'RELEASING' || s === 'NOT_YET_RELEASED') return 'ongoing';
        return 'ongoing';
    }

    function itemFromMedia(m) {
        if (!m || !m.slug) return null;
        var d = {
            title: pickTitle(m.title),
            url: abs('/anime/' + encodeURIComponent(m.slug)),
            posterUrl: posterOf(m),
            type: 'anime',
            description: stripTags(m.description),
            status: statusOf(m.status),
            headers: { 'Referer': BASE + '/' }
        };
        if (Array.isArray(m.genres) && m.genres.length) d.genres = m.genres.slice(0, 5);
        if (m.seasonYear) d.releaseDate = String(m.seasonYear);
        if (m.averageScore) d.rating = String(m.averageScore / 10);
        // Keep the AniList id around: loadStreams can use it without a second lookup.
        d.anilistId = m.id || 0;
        return new MultimediaItem(d);
    }

    function mediaFromPage(json) {
        var page = json && json.data && json.data.Page;
        return (page && Array.isArray(page.media)) ? page.media : [];
    }

    function parseSlug(url) {
        var s = String(url || '');
        var m = /^(?:https?:\/\/[^\/]+)?\/(?:anime|watch)\/([^/?#]+)/i.exec(s);
        if (m) {
            try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; }
        }
        m = /\/([A-Za-z0-9_-]{6,})$/.exec(s);
        return m ? m[1] : '';
    }

    function parseWatch(url) {
        var s = String(url || '');
        var m = /^(?:https?:\/\/[^\/]+)?\/watch\/([^/?#]+)\/(\d+)/i.exec(s);
        if (m) {
            try { return { slug: decodeURIComponent(m[1]), ep: parseInt(m[2], 10) }; }
            catch (e) { return { slug: m[1], ep: parseInt(m[2], 10) }; }
        }
        return { slug: parseSlug(s), ep: 1 };
    }

    function subtitleList(entries) {
        var out = [], seen = {};
        for (var i = 0; i < entries.length; i++) {
            var subs = (entries[i] && entries[i].subtitles) || [];
            for (var j = 0; j < subs.length; j++) {
                var st = subs[j];
                if (st && st.url && !seen[st.url]) {
                    seen[st.url] = 1;
                    out.push({
                        url: st.url,
                        lang: st.lang || 'en',
                        label: st.label || st.lang || 'Subtitle'
                    });
                }
            }
        }
        return out;
    }

    function isBad(host, list) {
        for (var i = 0; i < list.length; i++) if (host.indexOf(list[i]) !== -1) return true;
        return false;
    }

    /**
     * Convert one miruro group ("sub" / "dub") into StreamResults.
     * HLS links go through the site's own /api/miruro-hls proxy so the
     * Referer + expiring token are handled server side.
     */
    function miruroStreams(entries, label, subs, usedHosts, limit) {
        var out = [];
        for (var i = 0; i < entries.length && out.length < limit; i++) {
            var entry = entries[i] || {};
            var streams = entry.streams || [];
            for (var j = 0; j < streams.length && out.length < limit; j++) {
                var s = streams[j];
                if (!s || !s.url) continue;
                var host = hostname(s.url);
                if (!host || isBad(host, BAD_HLS) || isBad(host, BAD_EMBED)) continue;
                if (usedHosts[label + ':' + host]) continue;

                var ref = (s.headers && (s.headers.Referer || s.headers.referer)) || '';
                var url = s.url;
                var headers = { 'Referer': ref || BASE + '/' };
                var source = label + ' · ' + (entry.name || 'Miruro') + ' · ' +
                    (s.server || s.name || 'HLS');

                if (s.isM3U8 || /\.m3u8(?:\?|$)/i.test(url)) {
                    url = BASE + '/api/miruro-hls' +
                        (ref ? '?ref=' + encodeURIComponent(ref) + '&url=' + encodeURIComponent(url)
                            : '?url=' + encodeURIComponent(url));
                    headers = { 'Referer': BASE + '/' };
                } else if (!/^https?:\/\//i.test(url)) {
                    continue;
                }

                usedHosts[label + ':' + host] = 1;
                out.push(new StreamResult({
                    url: url,
                    source: source,
                    quality: s.quality || 'Auto',
                    headers: headers,
                    subtitles: subs.slice()
                }));
            }
        }
        return out;
    }

    // ------------------------------------------------------------ getHome

    async function getHome(cb) {
        try {
            // Labels follow tsukuyomi.tv's own home page. "Trending" is kept as
            // the app's featured carousel; the other labels are normal rows.
            var groups = [
                ['Trending', 'trending'],
                ['Trending Now', 'trending'],
                ['Airing Now', 'recently-updated'],
                ['Top Rated', 'top-rated'],
                ['Popular', 'popular'],
                ['Upcoming', 'top-upcoming']
            ];

            // Fetch each endpoint once, then reuse it for both trending rows.
            var urls = {}, keys = [], i;
            for (i = 0; i < groups.length; i++) {
                if (!urls[groups[i][1]]) {
                    urls[groups[i][1]] = BASE + '/api/library/media/' + groups[i][1] +
                        '?adult=false&limit=20';
                    keys.push(groups[i][1]);
                }
            }
            var results = await Promise.all(keys.map(function (k) { return getJSON(urls[k]); }));
            var pages = {};
            for (i = 0; i < results.length; i++) pages[keys[i]] = results[i];

            var data = {};
            for (i = 0; i < groups.length; i++) {
                var items = [], seen = {};
                var media = mediaFromPage(pages[groups[i][1]]);
                for (var j = 0; j < media.length; j++) {
                    var it = itemFromMedia(media[j]);
                    // Dedupe inside each row only: the same title may legitimately
                    // appear in several categories.
                    if (it && !seen[it.url]) {
                        seen[it.url] = 1;
                        items.push(it);
                    }
                }
                data[groups[i][0]] = items;
            }
            cb({ success: true, data: data });
        } catch (e) {
            cb({ success: false, errorCode: 'HOME_ERROR', message: String((e && e.stack) || e) });
        }
    }

    // ------------------------------------------------------------- search

    async function search(query, pageOrCb, cb) {
        var page = 1, done = cb;
        if (typeof pageOrCb === 'function') done = pageOrCb;
        else if (typeof pageOrCb === 'number') page = pageOrCb;
        if (typeof done !== 'function') done = function () {};

        try {
            var url = BASE + '/api/library/media/search?q=' + encodeURIComponent(query || '') +
                '&page=' + page + '&adult=false';
            var json = await getJSON(url);
            var items = [], media = mediaFromPage(json);
            for (var i = 0; i < media.length; i++) {
                var it = itemFromMedia(media[i]);
                if (it) items.push(it);
            }
            done({ success: true, data: items });
        } catch (e) {
            done({ success: false, errorCode: 'SEARCH_ERROR', message: String((e && e.stack) || e) });
        }
    }

    // --------------------------------------------------------------- load

    async function load(url, cb) {
        try {
            var slug = parseSlug(url);
            if (!slug) throw new Error('Invalid Tsukuyomi URL: ' + url);

            var json = await getJSON(BASE + '/api/library/media/by-slug/' + encodeURIComponent(slug));
            var m = json && json.data && json.data.Media;
            if (!m) throw new Error('Anime not found: ' + slug);

            var episodes = [], seenEps = {};
            var data = Array.isArray(m.episodeData) ? m.episodeData : [];
            data.sort(function (a, b) {
                return ((Number(a && a.season) || 1) - (Number(b && b.season) || 1)) ||
                    (Number(a && a.number) - Number(b && b.number));
            });
            for (var i = 0; i < data.length; i++) {
                var e = data[i];
                var num = Number(e && e.number);
                if (!e || !isFinite(num) || num <= 0 || seenEps[num]) continue;
                // Specials can reuse an episode number; the site's watch URL is
                // number based, so keep only the first entry per number.
                seenEps[num] = 1;
                episodes.push(new Episode({
                    name: 'Episode ' + num + (e.title ? ' — ' + String(e.title).slice(0, 70) : ''),
                    url: abs('/watch/' + encodeURIComponent(slug) + '/' + num),
                    season: Number(e.season) || 1,
                    episode: num,
                    posterUrl: e.thumbnail || '',
                    description: stripTags(e.synopsis),
                    headers: { 'Referer': BASE + '/' }
                }));
            }
            var d = {
                title: pickTitle(m.title),
                url: abs('/anime/' + encodeURIComponent(slug)),
                posterUrl: posterOf(m),
                type: 'anime',
                description: stripTags(m.description),
                status: statusOf(m.status),
                headers: { 'Referer': BASE + '/' },
                episodes: episodes
            };
            if (Array.isArray(m.genres) && m.genres.length) d.genres = m.genres.slice(0, 5);
            if (m.seasonYear) d.releaseDate = String(m.seasonYear);
            d.anilistId = m.id || 0;

            cb({ success: true, data: new MultimediaItem(d) });
        } catch (e) {
            cb({ success: false, errorCode: 'LOAD_ERROR', message: String((e && e.stack) || e) });
        }
    }

    // -------------------------------------------------------- loadStreams

    async function loadStreams(url, cb) {
        try {
            var info = parseWatch(url);
            if (!info.slug || !info.ep) throw new Error('Invalid Tsukuyomi episode URL: ' + url);

            var detail = await getJSON(BASE + '/api/library/media/by-slug/' + encodeURIComponent(info.slug));
            var m = detail && detail.data && detail.data.Media;
            if (!m) throw new Error('Anime not found: ' + info.slug);

            var sources = await getJSON(BASE + '/api/miruro/all-sources?anilistId=' +
                encodeURIComponent(m.id) + '&episode=' + info.ep);

            var out = [], used = {}, subs = [];
            if (sources) {
                var sub = Array.isArray(sources.sub) ? sources.sub : [];
                var dub = Array.isArray(sources.dub) ? sources.dub : [];
                subs = subtitleList(sub.concat(dub));
                out = out.concat(miruroStreams(sub, 'Sub', subs, used, 8));
                out = out.concat(miruroStreams(dub, 'Dub', subs, used, 8));
            }

            // Fallback: flixcloud embeds, resolved with the built-in extractors.
            if (!out.length && m.id && typeof loadExtractor === 'function') {
                var flix = await getJSON(BASE + '/api/flix/sources?id=' +
                    encodeURIComponent(m.id) + '&ep=' + info.ep);
                var flixSources = (flix && Array.isArray(flix.sources)) ? flix.sources : [];
                for (var i = 0; i < flixSources.length && out.length < 4; i++) {
                    var f = flixSources[i];
                    if (!f || !f.url) continue;
                    var host = hostname(f.url);
                    if (isBad(host, BAD_EMBED)) continue;
                    try {
                        var found = await loadExtractor(f.url);
                        if (found && found.length) {
                            for (var k = 0; k < found.length && out.length < 4; k++) {
                                var s = found[k];
                                if (!s || !s.url) continue;
                                out.push(new StreamResult({
                                    url: s.url,
                                    source: 'Sub · ' + (f.name || 'Flix') + ' · ' + (s.source || 'HD'),
                                    quality: s.quality || 'Auto',
                                    headers: s.headers || { 'Referer': BASE + '/' },
                                    subtitles: subs.slice()
                                }));
                            }
                        } else {
                            out.push(new StreamResult({
                                url: f.url,
                                source: 'Sub · ' + (f.name || 'Flix') + ' (embed)',
                                quality: 'Auto',
                                headers: { 'Referer': BASE + '/' },
                                subtitles: subs.slice()
                            }));
                        }
                    } catch (e2) {
                        out.push(new StreamResult({
                            url: f.url,
                            source: 'Sub · ' + (f.name || 'Flix') + ' (embed)',
                            quality: 'Auto',
                            headers: { 'Referer': BASE + '/' }
                        }));
                    }
                }
            }

            cb({ success: true, data: out.slice(0, 12) });
        } catch (e) {
            cb({ success: false, errorCode: 'STREAM_ERROR', message: String((e && e.stack) || e) });
        }
    }

    globalThis.getHome = getHome;
    globalThis.search = search;
    globalThis.load = load;
    globalThis.loadStreams = loadStreams;
})();
