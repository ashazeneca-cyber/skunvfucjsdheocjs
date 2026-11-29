/**
 * RAPSONYX V4.3 Half-Body Lobby Animation Orchestrator
 * - Coordinates IdlePoseControllerV4 (3 interactive presets + mouse look-at) & EmotePlayerV3 (100ms JSON)
 * - Captures all 90 V4.3 bone restQuats cleanly at attach without freezing physics chains or pruning morphs
 * - Smooth 0.25s Idle->Emote & 0.30s Emote->Idle crossfade with optional OGG audio sync
 * - Hard Solid GLB protection every frame: mouthOpen === 0.0, mouthSmile <= 0.42, Jaw locked
 */

import * as THREE from 'three';
import { AssetRegistry } from '../core/AssetRegistry.js';
import { AudioDirector } from '../core/AudioDirector.js';
import { EventBus } from '../core/EventBus.js';
import { IdlePoseControllerV4, IDLE_PRESETS } from './IdlePoseControllerV4.js';
import { EmotePlayerV3 } from './EmotePlayerV3.js';

function normalizeBoneName(name) {
  return String(name || '').toLowerCase().replace(/^mixamorig:?/, '').replace(/[^a-z0-9]/g, '');
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class LobbyEmotePlayer {
  constructor() {
    this.loaded = false;
    this.attached = false;
    this.mode = 'IDLE'; // 'IDLE' | 'EMOTE'
    this.emoteBlend = 0.0;
    this.fadeInSec = 0.25;
    this.fadeOutSec = 0.30;

    this.idleController = new IdlePoseControllerV4();
    this.emoteV3 = new EmotePlayerV3();

    this._loadPromise = null;
    this.modelRoot = null;
    this.boneMap = new Map();
    this.allBoneEntries = [];
    this.jawEntry = null;
    this.skinnedMeshes = [];
    this.morphMeshes = [];
    this.morphCount = 0;

    // Audio playback (optional OGG acompañamiento)
    this.audioEl = null;
    this.audioUrl = null;
    this.audioGestureUnlocked = false;
    this.audioSynced = false;
    this.pendingAudioSync = false;
    this.currentTimeSec = 0;
    this.lastWallNowMs = 0;
    this.stoppingAudioFade = false;
    this.stopAudioTimer = 0;
    this.stopAudioStartVol = 0;
    this._unsubMute = null;
    this._onStateChangeCb = null;
  }

  onStateChange(cb) {
    this._onStateChangeCb = typeof cb === 'function' ? cb : null;
  }

  _emitStateChange() {
    if (this._onStateChangeCb) {
      this._onStateChangeCb(this.getState());
    }
  }

  setGazeTarget(nx = 0, ny = 0, opts = {}) {
    this.idleController.setGazeTarget(nx, ny, opts);
  }

  setCursorNormalized(nx = 0, ny = 0) {
    this.idleController.setGazeTarget(nx, -ny, { isTouch: false });
  }

  setIdlePreset(presetName = 'relaxed_idol') {
    const ok = this.idleController.setPreset(presetName);
    if (ok) this._emitStateChange();
    return ok;
  }

  getIdlePresets() {
    return Object.keys(IDLE_PRESETS);
  }

  async loadEmote(jsonAlias = 'lobby_emote_v3_json', audioAlias = 'lobby_emote_intro_ogg') {
    if (this.loaded) return true;
    if (this._loadPromise) return this._loadPromise;

    this._loadPromise = (async () => {
      const [_, oggUrl] = await Promise.all([
        this.emoteV3.load(jsonAlias),
        AssetRegistry.getBlobUrl(audioAlias, 'audio/ogg').catch(() => null)
      ]);
      if (oggUrl) {
        this._setupAudioElement(oggUrl);
      }
      this.loaded = true;
      return true;
    })().catch((err) => {
      this._loadPromise = null;
      throw err;
    });

    return this._loadPromise;
  }

  _setupAudioElement(url) {
    this._teardownAudio();
    this.audioUrl = url;
    if (typeof Audio === 'undefined' || !url) return;

    const el = new Audio(url);
    el.preload = 'auto';
    el.loop = false;
    el.muted = AudioDirector.isMuted();
    el.volume = 0;
    el.addEventListener('ended', () => {
      this.audioSynced = false;
      this.pendingAudioSync = false;
      this.stoppingAudioFade = false;
      el.volume = 0;
      if (this.mode === 'EMOTE') {
        this.stopEmote({ fadeOutSec: this.fadeOutSec });
      }
    });
    this.audioEl = el;

    this._unsubMute = EventBus.on('audio:muteChanged', (muted) => {
      if (!this.audioEl) return;
      this.audioEl.muted = Boolean(muted);
      if (!muted && this.mode === 'EMOTE') {
        this.syncAudioOnUserGesture();
      } else if (muted) {
        this.audioSynced = false;
        this.lastWallNowMs = performance.now();
      }
      this._emitStateChange();
    });
  }

  _teardownAudio() {
    if (this._unsubMute) {
      this._unsubMute();
      this._unsubMute = null;
    }
    if (this.audioEl) {
      try {
        this.audioEl.pause();
        this.audioEl.src = '';
      } catch (_) {}
      this.audioEl = null;
    }
    this.audioSynced = false;
    this.pendingAudioSync = false;
    this.stoppingAudioFade = false;
  }

  unlockAudioGesture() {
    this.audioGestureUnlocked = true;
    if (!this.audioEl || this.mode === 'EMOTE') return;
    try {
      const wasMuted = this.audioEl.muted;
      this.audioEl.muted = true;
      this.audioEl.volume = 0;
      const p = this.audioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (this.mode !== 'EMOTE' && this.audioEl) {
            this.audioEl.pause();
            this.audioEl.currentTime = 0;
            this.audioEl.muted = wasMuted || AudioDirector.isMuted();
          }
        }).catch(() => {});
      }
    } catch (_) {}
  }

  _registerBone(boneObj) {
    if (!boneObj || !boneObj.name) return;
    const key = normalizeBoneName(boneObj.name);
    if (!key || this.boneMap.has(key)) return;
    boneObj.matrixAutoUpdate = true;
    const entry = {
      bone: boneObj,
      name: boneObj.name,
      restPos: boneObj.position.clone(),
      restQuat: boneObj.quaternion.clone()
    };
    this.boneMap.set(key, entry);
    this.allBoneEntries.push(entry);
  }

  _getBone(names) {
    const list = Array.isArray(names) ? names : [names];
    for (let i = 0; i < list.length; i++) {
      const entry = this.boneMap.get(normalizeBoneName(list[i]));
      if (entry) return entry;
    }
    return null;
  }

  attach(modelRoot) {
    this.detach();
    if (!modelRoot) return;
    this.modelRoot = modelRoot;
    modelRoot.updateMatrixWorld(true);

    const morphMeshes = [];
    const skinnedMeshes = [];
    let maxMorphs = 0;

    modelRoot.traverse((obj) => {
      if (obj.isSkinnedMesh) {
        skinnedMeshes.push(obj);
        const bones = obj.skeleton?.bones;
        if (Array.isArray(bones)) {
          for (let b = 0; b < bones.length; b++) {
            this._registerBone(bones[b]);
          }
        }
      }
      if (obj.isBone) {
        this._registerBone(obj);
      }
      if (obj.isMesh && obj.morphTargetDictionary && obj.morphTargetInfluences) {
        const d = obj.morphTargetDictionary;
        maxMorphs = Math.max(maxMorphs, Object.keys(d).length);
        morphMeshes.push({
          mesh: obj,
          inf: obj.morphTargetInfluences,
          dict: d,
          idx: {
            eyeBlinkLeft: d.eyeBlinkLeft,
            eyeBlinkRight: d.eyeBlinkRight,
            eyeLookUp: d.eyeLookUp,
            eyeLookDown: d.eyeLookDown,
            eyeLookLeft: d.eyeLookLeft,
            eyeLookRight: d.eyeLookRight,
            mouthSmile: d.mouthSmile,
            mouthOpen: d.mouthOpen,
            browUp: d.browUp,
            browDown: d.browDown
          }
        });
      }
    });

    this.skinnedMeshes = skinnedMeshes;
    this.morphMeshes = morphMeshes;
    this.morphCount = maxMorphs;
    this.jawEntry = this._getBone(['Jaw']);

    const lookupFn = (names) => this._getBone(names);
    this.idleController.attach(modelRoot, lookupFn, this.allBoneEntries, morphMeshes);
    this.emoteV3.attach(lookupFn, morphMeshes);
    this.attached = true;

    console.log(
      `[LobbyEmotePlayer] V4.3 rig attached: rigBones=${this.allBoneEntries.length}, emoteBones=${this.emoteV3.boundBoneCount}/${this.emoteV3.boneNames.length}, morphs=${this.morphCount}, preset=${this.idleController.getPresetName()}`
    );
  }

  detach() {
    this.idleController.detach();
    this.emoteV3.detach();
    this._resetRigToRest();
    this.modelRoot = null;
    this.boneMap.clear();
    this.allBoneEntries = [];
    this.jawEntry = null;
    this.skinnedMeshes = [];
    this.morphMeshes = [];
    this.morphCount = 0;
    this.attached = false;
  }

  dispose() {
    this._teardownAudio();
    this.detach();
    this.loaded = false;
  }

  _resetRigToRest() {
    for (let i = 0; i < this.allBoneEntries.length; i++) {
      const entry = this.allBoneEntries[i];
      entry.bone.position.copy(entry.restPos);
      entry.bone.quaternion.copy(entry.restQuat);
    }
    for (let i = 0; i < this.morphMeshes.length; i++) {
      this.morphMeshes[i].inf.fill(0);
    }
    for (let i = 0; i < this.skinnedMeshes.length; i++) {
      this.skinnedMeshes[i].skeleton?.update?.();
    }
  }

  playEmote({ fadeInSec = 0.25 } = {}) {
    if (!this.emoteV3.loaded) return;
    AudioDirector.stopBgm();
    this.mode = 'EMOTE';
    this.fadeInSec = Math.max(0.05, Number(fadeInSec) || 0.25);
    this.stoppingAudioFade = false;
    this.currentTimeSec = 0;
    this.lastWallNowMs = performance.now();
    this.audioSynced = false;

    if (this.audioEl) {
      this.audioEl.muted = AudioDirector.isMuted();
      this.audioEl.volume = 0;
      try {
        this.audioEl.currentTime = 0;
      } catch (_) {}
      if (AudioDirector.isMuted()) {
        this.pendingAudioSync = true;
      } else {
        const p = this.audioEl.play();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            this.audioSynced = Boolean(this.audioEl && !this.audioEl.paused && !this.audioEl.muted);
            this.pendingAudioSync = !this.audioSynced;
            this._emitStateChange();
          }).catch(() => {
            this.audioSynced = false;
            this.pendingAudioSync = true;
            this._emitStateChange();
          });
        }
      }
    }
    this._emitStateChange();
  }

  syncAudioOnUserGesture() {
    this.audioGestureUnlocked = true;
    if (!this.audioEl || this.mode !== 'EMOTE') return;
    const muted = AudioDirector.isMuted();
    this.audioEl.muted = muted;
    if (muted) {
      this.audioSynced = false;
      this.pendingAudioSync = true;
      return;
    }
    AudioDirector.stopBgm();
    try {
      const targetTime = clamp(this.currentTimeSec, 0, Math.max(0, this.emoteV3.durationSec - 0.05));
      if (Math.abs((this.audioEl.currentTime || 0) - targetTime) > 0.08) {
        this.audioEl.currentTime = targetTime;
      }
      const p = this.audioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          this.audioSynced = Boolean(this.audioEl && !this.audioEl.paused && !this.audioEl.muted);
          this.pendingAudioSync = false;
          this._emitStateChange();
        }).catch(() => {});
      }
    } catch (_) {}
  }

  stopEmote({ fadeOutSec = 0.30 } = {}) {
    const wasEmote = this.mode === 'EMOTE';
    this.mode = 'IDLE';
    this.fadeOutSec = Math.max(0.05, Number(fadeOutSec) || 0.30);
    this.audioSynced = false;
    this.pendingAudioSync = false;

    if (this.audioEl && !this.audioEl.paused && this.fadeOutSec > 0.02) {
      this.stoppingAudioFade = true;
      this.stopAudioTimer = 0;
      this.stopAudioStartVol = this.audioEl.volume || 0;
    } else if (this.audioEl) {
      this.stoppingAudioFade = false;
      try {
        this.audioEl.volume = 0;
        this.audioEl.pause();
      } catch (_) {}
    }

    if (wasEmote) {
      this._emitStateChange();
    }
  }

  handleTap() {
    if (this.mode === 'IDLE') {
      this.playEmote({ fadeInSec: 0.25 });
      return this.mode;
    }
    if (this.mode === 'EMOTE' && this.pendingAudioSync && !AudioDirector.isMuted()) {
      this.syncAudioOnUserGesture();
      return this.mode;
    }
    this.stopEmote({ fadeOutSec: 0.30 });
    return this.mode;
  }

  toggleEmoteIdle() {
    if (this.mode === 'EMOTE') {
      this.stopEmote({ fadeOutSec: 0.30 });
    } else {
      this.playEmote({ fadeInSec: 0.25 });
    }
    return this.mode;
  }

  _updateAudioEnvelope(dt, remainingSec) {
    if (!this.audioEl) return;
    if (this.stoppingAudioFade) {
      this.stopAudioTimer += dt;
      const ratio = clamp(1 - this.stopAudioTimer / Math.max(0.01, this.fadeOutSec), 0, 1);
      this.audioEl.volume = clamp(this.stopAudioStartVol * ratio, 0, 1);
      if (ratio <= 0.005) {
        this.stoppingAudioFade = false;
        this.audioEl.volume = 0;
        try {
          this.audioEl.pause();
        } catch (_) {}
      }
      return;
    }
    if (this.mode !== 'EMOTE') return;
    const targetVol = AudioDirector.isMuted() ? 0 : getConfiguredEmoteVolume();
    const fadeIn = clamp(this.currentTimeSec / 1.0, 0, 1);
    const fadeOut = remainingSec <= 1.5 ? clamp(remainingSec / 1.5, 0, 1) : 1.0;
    this.audioEl.volume = clamp(targetVol * fadeIn * fadeOut, 0, 1);
  }

  _enforceSolidGlbGuards() {
    if (this.jawEntry) {
      this.jawEntry.bone.quaternion.copy(this.jawEntry.restQuat);
    }
    for (let i = 0; i < this.morphMeshes.length; i++) {
      const { inf, idx } = this.morphMeshes[i];
      if (idx.mouthOpen !== undefined) inf[idx.mouthOpen] = 0.0;
      if (idx.mouthSmile !== undefined) {
        const s = inf[idx.mouthSmile] || 0;
        inf[idx.mouthSmile] = clamp(s, 0, 0.42);
      }
    }
  }

  update(dt) {
    if (!this.attached) return;
    const nowMs = performance.now();
    const cdt = clamp(dt || 0.016, 0.001, 0.05);

    if (this.mode === 'EMOTE' && this.emoteV3.loaded) {
      this.emoteBlend = Math.min(1.0, this.emoteBlend + cdt / this.fadeInSec);
      if (this.audioEl && !this.audioEl.paused && !this.audioEl.muted && Number.isFinite(this.audioEl.currentTime)) {
        this.currentTimeSec = this.audioEl.currentTime;
        this.audioSynced = true;
        this.pendingAudioSync = false;
        this.lastWallNowMs = nowMs;
      } else {
        this.audioSynced = false;
        const wallStep = clamp((nowMs - (this.lastWallNowMs || nowMs)) / 1000, 0.001, 0.12);
        this.lastWallNowMs = nowMs;
        this.currentTimeSec += wallStep;
      }

      const remainingSec = Math.max(0, this.emoteV3.durationSec - this.currentTimeSec);
      this._updateAudioEnvelope(cdt, remainingSec);
      if (remainingSec <= 0.02 || this.currentTimeSec >= this.emoteV3.durationSec) {
        this.stopEmote({ fadeOutSec: this.fadeOutSec });
      }
    } else {
      this.emoteBlend = Math.max(0.0, this.emoteBlend - cdt / this.fadeOutSec);
      this._updateAudioEnvelope(cdt, 0);
    }

    if (this.emoteBlend < 0.999) {
      this.idleController.update(cdt);
    }

    if (this.emoteBlend > 0.001 && this.emoteV3.loaded) {
      this.emoteV3.applyFrame(this.currentTimeSec, this.emoteBlend);
    }

    this._enforceSolidGlbGuards();

    for (let i = 0; i < this.skinnedMeshes.length; i++) {
      this.skinnedMeshes[i].skeleton?.update?.();
    }
  }

  getMorphDebug() {
    if (!this.morphMeshes.length) return null;
    const { inf, idx } = this.morphMeshes[0];
    const read = (i) => (i !== undefined ? Number((inf[i] || 0).toFixed(3)) : 0);
    let jawLocked = true;
    if (this.jawEntry) {
      const q = this.jawEntry.bone.quaternion;
      const r = this.jawEntry.restQuat;
      jawLocked =
        Math.abs(q.x - r.x) < 1e-4 &&
        Math.abs(q.y - r.y) < 1e-4 &&
        Math.abs(q.z - r.z) < 1e-4 &&
        Math.abs(q.w - r.w) < 1e-4;
    }
    return {
      mouthOpen: read(idx.mouthOpen),
      mouthSmile: read(idx.mouthSmile),
      eyeBlinkLeft: read(idx.eyeBlinkLeft),
      eyeBlinkRight: read(idx.eyeBlinkRight),
      eyeLookLeft: read(idx.eyeLookLeft),
      eyeLookRight: read(idx.eyeLookRight),
      eyeLookUp: read(idx.eyeLookUp),
      eyeLookDown: read(idx.eyeLookDown),
      browUp: read(idx.browUp),
      browDown: read(idx.browDown),
      jawLocked
    };
  }

  getState() {
    const dbg = this.getMorphDebug();
    return {
      loaded: this.loaded,
      attached: this.attached,
      mode: this.mode,
      idlePreset: this.idleController.getPresetName(),
      emoteBlend: Number(this.emoteBlend.toFixed(3)),
      frame: this.emoteV3.lastFrameIdx,
      totalFrames: this.emoteV3.totalFrames,
      durationSec: Number(this.emoteV3.durationSec.toFixed(2)),
      currentTime: Number(this.currentTimeSec.toFixed(3)),
      audioSynced: this.audioSynced,
      pendingAudioSync: this.pendingAudioSync,
      audioVolume: this.audioEl ? Number(this.audioEl.volume.toFixed(3)) : 0,
      rigBones: this.allBoneEntries.length,
      boundBones: this.emoteV3.boundBoneCount,
      emoteBoneTotal: this.emoteV3.boneNames.length,
      morphCount: this.morphCount,
      mouthOpen: dbg ? dbg.mouthOpen : 0,
      mouthSmile: dbg ? dbg.mouthSmile : 0,
      jawLocked: dbg ? dbg.jawLocked : true
    };
  }
}

function getConfiguredEmoteVolume() {
  try {
    const raw = localStorage.getItem('rapsonyx_settings');
    if (raw) {
      const s = JSON.parse(raw);
      return Number(s.masterVolume ?? 0.85) * Number(s.bgmVolume ?? 0.85);
    }
  } catch (_) {}
  return 0.78;
}
