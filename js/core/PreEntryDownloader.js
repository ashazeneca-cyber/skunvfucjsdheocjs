/**
 * RAPSONYX Pre-Entry Gatekeeper & Priority-0 Boot Prefetcher
 * - Priority-0 (during black splash): downloads bg_loading_main + bgm_loading_main into Cache/IDB
 * - Starter Pack (concurrent queue = 3): downloads ONLY Christy Half-Body V4.3 (~3.8 MB, 200K tris), latarlobby.jpg & V3 100ms Emote (~1.2 MB)
 * - Keeps all 42 full-body hero packs strictly on-demand; 0% voice-over
 */

import { AssetRegistry } from './AssetRegistry.js';
import { LocalAssetCache } from './LocalAssetCache.js';

export const BOOT_PRIORITY_FILES = Object.freeze([
  { alias: 'bg_loading_main', mime: 'image/webp' },
  { alias: 'bgm_loading_main', mime: 'audio/mpeg' }
]);

export const STARTER_PHASES = Object.freeze([
  {
    id: 'phase_lobby_media_emotes',
    label: 'Fase 1: Latar Lobby Taman & Emote 100ms V3',
    files: [
      { alias: 'lobby_bg_garden', bytes: 1438074 },
      { alias: 'lobby_emote_v3_json', bytes: 1242649 },
      { alias: 'lobby_emote_intro_ogg', bytes: 680274, optional: true }
    ]
  },
  {
    id: 'phase_christy_halfbody',
    label: 'Fase 2: Christy (Team Passion) — Half-Body V4.3',
    files: [
      { alias: 'hero_christy_halfbody', bytes: 3980072 },
      { alias: 'hero_christy_halfbody_manifest', bytes: 3417, optional: true }
    ]
  }
]);

const STARTER_CACHE_VERSION = 'v43_rerig';
const STARTER_CACHE_VERSION_KEY = 'rapsonyx_starter_ver';
const EMOTE_CACHE_VERSION = 'v3_100ms';
const EMOTE_CACHE_VERSION_KEY = 'rapsonyx_emote_ver';

class PreEntryDownloaderService {
  constructor() {
    this.isDownloading = false;
    this.isReady = false;
    this.abortController = null;
    this.bootMediaReady = false;
  }

  getAllStarterItems() {
    const out = [];
    for (const phase of STARTER_PHASES) {
      for (const item of phase.files) {
        out.push({
          ...item,
          phaseId: phase.id,
          phaseLabel: phase.label,
          key: AssetRegistry.resolve(item.alias)
        });
      }
    }
    return out;
  }

  getAllStarterKeys() {
    return this.getAllStarterItems().map((i) => i.key);
  }

  getStarterTotalBytes() {
    return this.getAllStarterItems().reduce((acc, i) => acc + i.bytes, 0);
  }

  getRequiredStarterKeys() {
    return this.getAllStarterItems()
      .filter((i) => !i.optional)
      .map((i) => i.key);
  }

  async prefetchBootPriority2() {
    await LocalAssetCache.init();
    const results = await Promise.allSettled([
      AssetRegistry.fetchAssetArrayBuffer('bg_loading_main', { saveToCache: true, pinned: true, packId: 'boot_priority' }),
      AssetRegistry.fetchAssetArrayBuffer('bgm_loading_main', { saveToCache: true, pinned: true, packId: 'boot_priority' })
        .catch(() => AssetRegistry.fetchAssetArrayBuffer('bgm_01_lobby_pad', { saveToCache: true, pinned: true, packId: 'boot_priority' }))
    ]);
    const bgUrl = await AssetRegistry.getBlobUrl('bg_loading_main', 'image/webp').catch(() => 'startup/latarlobby.jpg');
    this.bootMediaReady = results.some((r) => r.status === 'fulfilled');
    return { ready: this.bootMediaReady, bgUrl };
  }

  async _ensureStarterCacheVersion() {
    if (typeof localStorage === 'undefined') return;
    if (localStorage.getItem(STARTER_CACHE_VERSION_KEY) === STARTER_CACHE_VERSION) return;
    const keysToInvalidate = [
      AssetRegistry.resolve('hero_christy_halfbody'),
      AssetRegistry.resolve('hero_christy_halfbody_manifest'),
      AssetRegistry.resolve('lobby_emote_v3_json'),
      AssetRegistry.resolve('lobby_emotes_manifest'),
      AssetRegistry.resolve('lobby_emote_intro_bin'),
      AssetRegistry.resolve('lobby_emote_intro_ogg')
    ];
    for (const k of keysToInvalidate) {
      await LocalAssetCache.delete(k, { force: true }).catch(() => false);
    }
    try {
      localStorage.setItem(STARTER_CACHE_VERSION_KEY, STARTER_CACHE_VERSION);
      localStorage.setItem(EMOTE_CACHE_VERSION_KEY, EMOTE_CACHE_VERSION);
    } catch (_) {}
  }

  async checkStarterReady() {
    await LocalAssetCache.init();
    await this._ensureStarterCacheVersion();
    const requiredKeys = this.getRequiredStarterKeys();
    const status = LocalAssetCache.getPackStatus(requiredKeys);
    this.isReady = status.complete;
    return {
      ready: status.complete,
      ...status
    };
  }

  async downloadStarterPack(onProgress = null) {
    if (this.isDownloading) return false;
    this.isDownloading = true;
    this.abortController = new AbortController();

    const items = this.getAllStarterItems();
    const totalBytes = items.reduce((acc, i) => acc + i.bytes, 0);
    let completedBytes = 0;
    const perItemBytes = new Map();
    const startTs = performance.now();

    const emitProgress = (status, item) => {
      if (!onProgress) return;
      let activeBytes = completedBytes;
      for (const v of perItemBytes.values()) activeBytes += v;
      const clamped = Math.min(totalBytes, activeBytes);
      const elapsedS = Math.max(0.1, (performance.now() - startTs) / 1000);
      const speedMbps = (clamped / (1024 * 1024)) / elapsedS;
      const pct = Math.min(99, Math.round((clamped / Math.max(1, totalBytes)) * 100));
      onProgress({
        status,
        percent: pct,
        downloadedBytes: clamped,
        totalBytes,
        speedMbps: Number(speedMbps.toFixed(2)),
        phaseLabel: item.phaseLabel,
        currentFile: item.key.split('/').pop()
      });
    };

    try {
      await LocalAssetCache.init();
      await this._ensureStarterCacheVersion();
      const queue = [...items];
      const concurrency = 3;

      const worker = async () => {
        while (queue.length > 0) {
          const item = queue.shift();
          if (!item) break;

          if (LocalAssetCache.has(item.key)) {
            completedBytes += item.bytes;
            emitProgress('CACHE_HIT', item);
            continue;
          }

          perItemBytes.set(item.key, 0);
          emitProgress('DOWNLOADING', item);
          try {
            await AssetRegistry.fetchAssetArrayBuffer(item.key, {
              saveToCache: true,
              pinned: !item.optional,
              packId: 'starter_pack',
              signal: this.abortController.signal,
              onProgress: (rec) => {
                perItemBytes.set(item.key, Math.min(item.bytes, rec));
                emitProgress('DOWNLOADING', item);
              }
            });
            perItemBytes.delete(item.key);
            completedBytes += item.bytes;
          } catch (err) {
            perItemBytes.delete(item.key);
            if (!item.optional) throw err;
          }
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));

      const finalVerify = await this.checkStarterReady();
      this.isReady = finalVerify.ready;
      if (!this.isReady) {
        throw new Error('Verifikasi integritas Starter Pack belum lengkap.');
      }

      if (onProgress) {
        onProgress({
          status: 'READY_LOCAL',
          percent: 100,
          downloadedBytes: totalBytes,
          totalBytes,
          speedMbps: 0,
          phaseLabel: 'ASET SIAP',
          currentFile: 'Christy (Team Passion) — Half-Body Lobby siap!'
        });
      }
      return true;
    } finally {
      this.isDownloading = false;
      this.abortController = null;
    }
  }

  abort() {
    if (this.abortController) {
      this.abortController.abort();
    }
  }
}

export const PreEntryDownloader = new PreEntryDownloaderService();
