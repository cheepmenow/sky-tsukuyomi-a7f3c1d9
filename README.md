# Tsukuyomi SkyStream Extension

SkyStream (Sky Gen 2) provider for [tsukuyomi.tv](https://tsukuyomi.tv/home).

## Fungsi

- `getHome(cb)` — Trending, Trending Now, Airing Now, Top Rated, Popular, Upcoming
- `search(query, page, cb)` — pencarian (mendukung pemanggilan `search(query, cb)` dari CLI)
- `load(url, cb)` — detail anime + daftar episode dari `/watch/<slug>/<episode>`
- `loadStreams(url, cb)` — sumber Sub/Dub dari `/api/miruro/all-sources`, HLS melalui proxy `/api/miruro-hls` situs

Semua URL dibangun dari `manifest.baseUrl`, bukan domain hardcode.

## Pasang

1. Di aplikasi SkyStream, tambahkan repo URL:
   `https://raw.githubusercontent.com/cheepmenow/sky-tsukuyomi-a7f3c1d9/main/repo.json`
2. Install plugin **Tsukuyomi** dari daftar.

## Build lokal

```sh
skystream validate
skystream test --path tsukuyomi -f getHome
skystream test --path tsukuyomi -f search -q "naruto"
skystream test --path tsukuyomi -f load -q "https://tsukuyomi.tv/anime/naruto-sNP_tr"
skystream test --path tsukuyomi -f loadStreams -q "https://tsukuyomi.tv/watch/naruto-sNP_tr/1"
skystream deploy -u https://raw.githubusercontent.com/cheepmenow/sky-tsukuyomi-a7f3c1d9/main/
```
