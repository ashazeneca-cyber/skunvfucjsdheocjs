/**
 * RAPSONYX Minimalist Cinematic Loading Screen & Starter Gatekeeper
 * - Uses Priority-0 bg_loading_main & bgm_loading_main while pulling Starter Pack (~33.2 MB)
 * - Displays sleek thin progress bar during download, then reveals borderless START GAME / CLICK TO BEGIN
 * - Bottom engine status bar shows NAI Engine status without obstructing artwork
 */

import { AssetRegistry } from '../core/AssetRegistry.js';
import { AudioDirector } from '../core/AudioDirector.js';
import { PreEntryDownloader } from '../core/PreEntryDownloader.js';
import { SceneDirector } from '../core/SceneDirector.js';
import { enterMobileLandscapeFullscreen } from '../core/ViewportDisplayManager.js';

export class LoadingScreenUI {
  constructor(onEnterLobby, { onUserGestureUnlock = null } = {}) {
    this.onEnterLobby = onEnterLobby;
    this.onUserGestureUnlock = onUserGestureUnlock;

    this.rootEl = document.getElementById('pre-entry-screen');
    this.bgLayerEl = document.getElementById('pre-entry-bg-layer');
    this.rapsonyxSvgEl = document.getElementById('pre-entry-rapsonyx-svg');
    this.muteBtn = document.getElementById('btn-loading-mute');
    this.muteLabelEl = document.getElementById('loading-mute-label');

    this.progressWrapEl = document.getElementById('pre-entry-progress-wrap');
    this.statusEl = document.getElementById('pre-entry-status-text');
    this.phaseEl = document.getElementById('pre-entry-phase-label');
    this.barFillEl = document.getElementById('pre-entry-progress-fill');
    this.enterBtn = document.getElementById('btn-enter-rapsonyx');
    this.retryBtn = document.getElementById('btn-retry-starter');
    this.engineTextEl = document.getElementById('pre-entry-engine-text');
  }

  async start(bootMedia = null) {
    if (!this.rootEl) return;
    SceneDirector.goTo('loading');

    if (this.retryBtn) {
      this.retryBtn.classList.add('hidden');
      this.retryBtn.textContent = 'Muat Ulang';
    }
    if (this.progressWrapEl) {
      this.progressWrapEl.classList.remove('hidden');
    }
    if (this.statusEl) {
      this.statusEl.style.color = '';
      this.statusEl.textContent = 'MEMERIKSA PAKET UTAMA...';
    }
    if (this.engineTextEl) {
      this.engineTextEl.textContent = 'NAI Engine • Memeriksa Aset';
    }

    if (this.rapsonyxSvgEl) {
      this.rapsonyxSvgEl.classList.add('active');
    }

    if (this.muteBtn) {
      this._syncMuteLabel();
      this.muteBtn.addEventListener('click', () => {
        AudioDirector.toggleMute();
        this._syncMuteLabel();
      });
    }

    if (this.enterBtn) {
      this.enterBtn.disabled = true;
      this.enterBtn.classList.add('hidden');
      this.enterBtn.addEventListener('click', () => this._handleEnterClicked());
    }
    if (this.retryBtn) {
      this.retryBtn.addEventListener('click', () => this.startDownloadSequence());
    }

    // Resolve Priority-0 backdrop + BGM in parallel so Gatekeeper starts immediately
    Promise.resolve(bootMedia?.priority2Promise || bootMedia)
      .then(async (resolved) => {
        if (this.bgLayerEl) {
          const bgUrl =
            resolved?.bgUrl ||
            (await AssetRegistry.getBlobUrl('bg_loading_main', 'image/webp').catch(() =>
              AssetRegistry.toCdnUrl('bg_loading_main')
            ));
          if (bgUrl) {
            this.bgLayerEl.style.backgroundImage = `url("${bgUrl}")`;
            this.bgLayerEl.classList.add('loaded');
          }
        }
        AudioDirector.playLoadingBgm().catch(() => {});
      })
      .catch(() => {});

    AssetRegistry.diagnoseCdnHealth().catch(() => {});

    await this.checkAndPrepareGate();
  }

  _syncMuteLabel() {
    const label = AudioDirector.isMuted() ? 'Suara: Bisu' : 'Suara: Nyala';
    if (this.muteLabelEl) {
      this.muteLabelEl.textContent = label;
    } else if (this.muteBtn) {
      this.muteBtn.textContent = label;
    }
  }

  async checkAndPrepareGate() {
    const check = await PreEntryDownloader.checkStarterReady();
    if (check.ready) {
      this._markReadyUI(check.cachedBytes || check.totalBytes);
      return true;
    }
    await this.startDownloadSequence();
    return PreEntryDownloader.isReady;
  }

  async startDownloadSequence() {
    if (this.retryBtn) this.retryBtn.classList.add('hidden');
    if (this.progressWrapEl) this.progressWrapEl.classList.remove('hidden');
    if (this.enterBtn) {
      this.enterBtn.disabled = true;
      this.enterBtn.classList.add('hidden');
    }

    try {
      await PreEntryDownloader.downloadStarterPack((p) => {
        const dlMB = (p.downloadedBytes / 1048576).toFixed(1);
        const totMB = (p.totalBytes / 1048576).toFixed(1);
        const pct = p.percent.toFixed(0);
        const spd = (p.speedMbps || 0).toFixed(1);

        if (p.status === 'READY_LOCAL') {
          this._markReadyUI(p.totalBytes);
        } else {
          if (this.statusEl) {
            this.statusEl.textContent = `MENGUNDUH ${dlMB} / ${totMB} MB (${pct}% • ${spd} MB/s)`;
          }
          if (this.phaseEl) {
            this.phaseEl.textContent = p.currentFile || p.phaseLabel;
          }
          if (this.barFillEl) {
            this.barFillEl.style.width = `${p.percent.toFixed(2)}%`;
          }
          if (this.engineTextEl) {
            this.engineTextEl.textContent = `NAI Engine • Mengunduh ${pct}%`;
          }
        }
      });
    } catch (err) {
      if (this.progressWrapEl) this.progressWrapEl.classList.remove('hidden');
      if (this.statusEl) {
        this.statusEl.style.color = '#fda4af';
        this.statusEl.textContent = `KONEKSI TERPUTUS: ${err.message || 'Gagal mengunduh aset starter'}`;
      }
      if (this.phaseEl) {
        this.phaseEl.textContent = 'Klik Muat Ulang untuk melanjutkan unduhan yang tertunda.';
      }
      if (this.engineTextEl) {
        this.engineTextEl.textContent = 'NAI Engine • Koneksi Terputus';
      }
      if (this.retryBtn) this.retryBtn.classList.remove('hidden');
    }
  }

  _markReadyUI(bytes) {
    const mb = (bytes / 1048576).toFixed(1);
    // Pre-hydrate & decode sunny garden lobby backdrop so Phase 0 is instantaneous
    AssetRegistry.getBlobUrl('lobby_bg_garden', 'image/jpeg')
      .then((blobUrl) => {
        if (!blobUrl) return;
        const bgEl = document.getElementById('lobby-backdrop-layer');
        if (bgEl) bgEl.style.backgroundImage = `url("${blobUrl}")`;
        const img = new Image();
        img.src = blobUrl;
        img.decode?.().catch(() => {});
      })
      .catch(() => {});

    if (this.barFillEl) {
      this.barFillEl.style.width = '100%';
    }
    if (this.progressWrapEl) {
      this.progressWrapEl.classList.add('hidden');
    }
    if (this.retryBtn) {
      this.retryBtn.classList.add('hidden');
    }
    if (this.enterBtn) {
      this.enterBtn.classList.remove('hidden');
      this.enterBtn.disabled = false;
    }
    if (this.engineTextEl) {
      this.engineTextEl.textContent = `NAI Engine • Ready (${mb} MB)`;
    }
  }

  async _handleEnterClicked() {
    if (!PreEntryDownloader.isReady) return;
    AudioDirector.unlock();
    if (typeof this.onUserGestureUnlock === 'function') {
      this.onUserGestureUnlock();
    }
    await enterMobileLandscapeFullscreen();
    AudioDirector.stopLoadingBgm();
    SceneDirector.goTo('lobby');
    if (typeof this.onEnterLobby === 'function') {
      this.onEnterLobby();
    }
  }
}
