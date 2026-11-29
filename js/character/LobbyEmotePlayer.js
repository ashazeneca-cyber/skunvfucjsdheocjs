/**
 * RAPSONYX Half-Body Interactive Lobby Emote Player (RPXM_v1 + OGG 0ms Sync)
 * - Parses binary RPXM_v1 header (16B LE) & 378B/frame payload into Float32Arrays
 * - Retargets 40 core/finger channels across 437-bone Christy rig via rest-pose deltas & slerp
 * - Maps 8 core blendshapes + viseme_aa + cursor eyeLook* across 36 GLB morph targets
 * - Locks frame timing to HTMLAudioElement.currentTime * fps (with seamless muted/autoplay fallback)
 * - Runs lightweight spring-damper secondary physics on Phys_Hair/Bang/FrontRibbon/JacketHem/SleeveLace
 */

import * as THREE from 'three';
import { AssetRegistry } from '../core/AssetRegistry.js';
import { AudioDirector } from '../core/AudioDirector.js';
import { EventBus } from '../core/EventBus.js';

const EXPECTED_MAGIC = 'RPXM';
const SPRING_CHAIN_PREFIX_RE = /^Phys_(Hair|Bang|FrontRibbon|JacketHem|SleeveLace)_(?:(.+?)_)?(\d+)$/i;

const FINGER_BONE_MAP = Object.freeze([
  [10, 'mixamorig:LeftHandThumb1', false, true],
  [11, 'mixamorig:LeftHandThumb2', false, true],
  [12, 'mixamorig:LeftHandThumb3', false, true],
  [13, 'mixamorig:LeftHandIndex1', false, false],
  [14, 'mixamorig:LeftHandIndex2', false, false],
  [15, 'mixamorig:LeftHandIndex3', false, false],
  [16, 'mixamorig:LeftHandMiddle1', false, false],
  [17, 'mixamorig:LeftHandMiddle2', false, false],
  [18, 'mixamorig:LeftHandMiddle3', false, false],
  [19, 'mixamorig:LeftHandRing1', false, false],
  [20, 'mixamorig:LeftHandRing2', false, false],
  [21, 'mixamorig:LeftHandRing3', false, false],
  [22, 'mixamorig:LeftHandPinky1', false, false],
  [23, 'mixamorig:LeftHandPinky2', false, false],
  [24, 'mixamorig:LeftHandPinky3', false, false],
  [25, 'mixamorig:RightHandThumb1', true, true],
  [26, 'mixamorig:RightHandThumb2', true, true],
  [27, 'mixamorig:RightHandThumb3', true, true],
  [28, 'mixamorig:RightHandIndex1', true, false],
  [29, 'mixamorig:RightHandIndex2', true, false],
  [30, 'mixamorig:RightHandIndex3', true, false],
  [31, 'mixamorig:RightHandMiddle1', true, false],
  [32, 'mixamorig:RightHandMiddle2', true, false],
  [33, 'mixamorig:RightHandMiddle3', true, false],
  [34, 'mixamorig:RightHandRing1', true, false],
  [35, 'mixamorig:RightHandRing2', true, false],
  [36, 'mixamorig:RightHandRing3', true, false],
  [37, 'mixamorig:RightHandPinky1', true, false],
  [38, 'mixamorig:RightHandPinky2', true, false],
  [39, 'mixamorig:RightHandPinky3', true, false]
]);

// Reusable scratch math objects (zero GC pressure in 60 FPS loop)
const _upY = new THREE.Vector3(0, 1, 0);
const _unitX = new THREE.Vector3(1, 0, 0);
const _unitZ = new THREE.Vector3(0, 0, 1);
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _vDir = new THREE.Vector3();
const _vTargetDir = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qC = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qSwing = new THREE.Quaternion();
const _qTargetLocal = new THREE.Quaternion();
const _qParentModel = new THREE.Quaternion();
const _qDefaultModel = new THREE.Quaternion();
const _qAppliedModel = new THREE.Quaternion();
const _qCur = new THREE.Quaternion();
const _qHipsModel = new THREE.Quaternion();
const _qSpine2Model = new THREE.Quaternion();
const _qShoulderModel = new THREE.Quaternion();
const _qUpperModel = new THREE.Quaternion();
const _qLowerModel = new THREE.Quaternion();
const _eTmp = new THREE.Euler(0, 0, 0, 'XYZ');
const _matRootInv = new THREE.Matrix4();
const _matBoneRel = new THREE.Matrix4();
const _qRootInv = new THREE.Quaternion();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class LobbyEmotePlayer {
  constructor() {
    this.loaded = false;
    this.attached = false;
    this.mode = 'IDLE'; // 'EMOTE' | 'IDLE'
    this.emoteWeight = 0;

    // Parsed RPXM_v1 data
    this.version = 1;
    this.fps = 30;
    this.frameCount = 0;
    this.boneCount = 40;
    this.blendCount = 52;
    this.durationSec = 0;
    this.quats = null;
    this.blends = null;
    this.sways = null;
    this.refSway = { x: 0.39, y: 0.0, z: 0.0 };

    // Timeline & 0ms Audio sync
    this.audioEl = null;
    this.audioUrl = null;
    this.currentTimeSec = 0;
    this.currentFrame = 0;
    this.perfStartMs = 0;
    this.audioSynced = false;
    this.pendingAudioSync = false;
    this._unsubMute = null;
    this._onStateChangeCb = null;

    // Rig & Morph references
    this.modelRoot = null;
    this.boneEntries = new Map();
    this.morphMeshes = [];
    this.morphCount = 0;
    this.fingerEntries = [];
    this.springChains = [];

    // Cursor & idle facial automation
    this.cursorX = 0;
    this.cursorY = 0;
    this.smoothCursorX = 0;
    this.smoothCursorY = 0;
    this.elapsedIdle = 0;
    this.blinkTimer = 3.4;
    this.isBlinking = false;
    this.blinkProgress = 0;

    // Head/Hip velocities for spring physics
    this.prevHeadYaw = 0;
    this.prevHeadRoll = 0;
    this.prevHipX = 0;
    this.currentBlends = new Float32Array(52);
  }

  onStateChange(cb) {
    this._onStateChangeCb = typeof cb === 'function' ? cb : null;
  }

  _emitStateChange() {
    if (this._onStateChangeCb) {
      this._onStateChangeCb(this.getState());
    }
  }

  setCursorNormalized(nx = 0, ny = 0) {
    this.cursorX = clamp(Number(nx) || 0, -1, 1);
    this.cursorY = clamp(Number(ny) || 0, -1, 1);
  }

  async loadEmote(binAlias = 'lobby_emote_intro_bin', audioAlias = 'lobby_emote_intro_ogg') {
    const [binBuf, oggUrl] = await Promise.all([
      AssetRegistry.fetchAssetArrayBuffer(binAlias, { saveToCache: true, pinned: true, packId: 'starter_pack' }),
      AssetRegistry.getBlobUrl(audioAlias, 'audio/ogg').catch(() => AssetRegistry.toCdnUrl(audioAlias))
    ]);

    this._parseRpxmBinary(binBuf);
    this._setupAudioElement(oggUrl);
    this.loaded = true;
    return true;
  }

  _parseRpxmBinary(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.byteLength < 16) {
      throw new Error('RPXM_v1 file too small');
    }
    const magic = String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]);
    if (magic !== EXPECTED_MAGIC) {
      throw new Error(`Invalid RPXM magic header: ${magic}`);
    }

    const dv = new DataView(arrayBuffer);
    this.version = dv.getUint16(4, true);
    this.fps = Math.max(1, dv.getUint16(6, true));
    this.frameCount = dv.getUint32(8, true);
    this.boneCount = dv.getUint16(12, true);
    this.blendCount = dv.getUint16(14, true);
    this.durationSec = this.frameCount / this.fps;

    const frameStride = this.boneCount * 8 + this.blendCount + 6;
    const expectedLen = 16 + this.frameCount * frameStride;
    if (bytes.byteLength < expectedLen) {
      throw new Error(`Truncated RPXM payload: ${bytes.byteLength} < ${expectedLen}`);
    }

    const quats = new Float32Array(this.frameCount * this.boneCount * 4);
    const blends = new Float32Array(this.frameCount * this.blendCount);
    const sways = new Float32Array(this.frameCount * 3);

    const prevQ = new Float32Array(this.boneCount * 4);
    let swaySumX = 0;

    for (let f = 0; f < this.frameCount; f++) {
      const fOff = 16 + f * frameStride;
      const qFrameBase = f * this.boneCount * 4;

      for (let b = 0; b < this.boneCount; b++) {
        const bOff = fOff + b * 8;
        let x = dv.getInt16(bOff, true) / 32767.0;
        let y = dv.getInt16(bOff + 2, true) / 32767.0;
        let z = dv.getInt16(bOff + 4, true) / 32767.0;
        let w = dv.getInt16(bOff + 6, true) / 32767.0;
        const len = Math.hypot(x, y, z, w) || 1.0;
        x /= len;
        y /= len;
        z /= len;
        w /= len;

        // Shortest-hemisphere continuity across frames
        const pIdx = b * 4;
        if (f > 0) {
          const dot = x * prevQ[pIdx] + y * prevQ[pIdx + 1] + z * prevQ[pIdx + 2] + w * prevQ[pIdx + 3];
          if (dot < 0) {
            x = -x;
            y = -y;
            z = -z;
            w = -w;
          }
        }
        prevQ[pIdx] = x;
        prevQ[pIdx + 1] = y;
        prevQ[pIdx + 2] = z;
        prevQ[pIdx + 3] = w;

        const outIdx = qFrameBase + b * 4;
        quats[outIdx] = x;
        quats[outIdx + 1] = y;
        quats[outIdx + 2] = z;
        quats[outIdx + 3] = w;
      }

      const bsOff = fOff + this.boneCount * 8;
      const bsFrameBase = f * this.blendCount;
      for (let k = 0; k < this.blendCount; k++) {
        blends[bsFrameBase + k] = bytes[bsOff + k] / 255.0;
      }

      const swOff = bsOff + this.blendCount;
      const sx = dv.getInt16(swOff, true) / 1000.0;
      const sy = dv.getInt16(swOff + 2, true) / 1000.0;
      const sz = dv.getInt16(swOff + 4, true) / 1000.0;
      const swBase = f * 3;
      sways[swBase] = sx;
      sways[swBase + 1] = sy;
      sways[swBase + 2] = sz;
      swaySumX += sx;
    }

    this.quats = quats;
    this.blends = blends;
    this.sways = sways;
    this.refSway = {
      x: this.frameCount > 0 ? swaySumX / this.frameCount : 0,
      y: 0,
      z: 0
    };
    this.currentBlends = new Float32Array(this.blendCount);
  }

  _setupAudioElement(url) {
    this._teardownAudio();
    this.audioUrl = url;
    if (typeof Audio === 'undefined' || !url) return;

    const el = new Audio(url);
    el.preload = 'auto';
    el.loop = false;
    el.muted = AudioDirector.isMuted();
    el.volume = Math.max(0, Math.min(1, GraphicsVolume()));
    el.addEventListener('ended', () => {
      this.audioSynced = false;
      this.pendingAudioSync = false;
      if (this.mode === 'EMOTE') {
        this.mode = 'IDLE';
        this._emitStateChange();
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
        this.perfStartMs = performance.now() - this.currentTimeSec * 1000;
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
  }

  attach(modelRoot) {
    this.detach();
    if (!modelRoot) return;
    this.modelRoot = modelRoot;
    modelRoot.updateMatrixWorld(true);

    _matRootInv.copy(modelRoot.matrixWorld).invert();
    _qRootInv.setFromRotationMatrix(_matRootInv);

    const byName = new Map();
    const morphMeshes = [];
    const springBuckets = new Map();

    modelRoot.traverse((obj) => {
      if (obj.isBone) {
        const clean = (obj.name || '').trim();
        byName.set(clean, obj);
        _matBoneRel.multiplyMatrices(_matRootInv, obj.matrixWorld);
        const relQuat = new THREE.Quaternion().setFromRotationMatrix(_matBoneRel);
        const relDir = _upY.clone().applyQuaternion(relQuat).normalize();
        this.boneEntries.set(clean, {
          bone: obj,
          restPos: obj.position.clone(),
          restQuat: obj.quaternion.clone(),
          restModelQuat: relQuat,
          restModelDir: relDir
        });

        const spMatch = SPRING_CHAIN_PREFIX_RE.exec(clean);
        if (spMatch) {
          const chainKey = `${spMatch[1]}_${spMatch[2] || 'main'}`;
          const segIdx = Number(spMatch[3]) || 0;
          if (!springBuckets.has(chainKey)) springBuckets.set(chainKey, []);
          springBuckets.get(chainKey).push({
            segIdx,
            bone: obj,
            restQuat: obj.quaternion.clone()
          });
        }
      }

      if (obj.isMesh && obj.morphTargetDictionary && obj.morphTargetInfluences) {
        const d = obj.morphTargetDictionary;
        this.morphCount = Math.max(this.morphCount, Object.keys(d).length);
        morphMeshes.push({
          mesh: obj,
          inf: obj.morphTargetInfluences,
          idx: {
            eyeBlinkLeft: d.eyeBlinkLeft,
            eyeBlinkRight: d.eyeBlinkRight,
            jawOpen: d.jawOpen,
            viseme_aa: d.viseme_aa,
            mouthSmileLeft: d.mouthSmileLeft,
            mouthSmileRight: d.mouthSmileRight,
            browInnerUp: d.browInnerUp,
            browOuterUpLeft: d.browOuterUpLeft,
            browOuterUpRight: d.browOuterUpRight,
            eyeLookLeft: d.eyeLookLeft,
            eyeLookRight: d.eyeLookRight,
            eyeLookUp: d.eyeLookUp,
            eyeLookDown: d.eyeLookDown
          }
        });
      }
    });

    this.morphMeshes = morphMeshes;
    this.fingerEntries = [];
    for (const [binIdx, rigName, isRight, isThumb] of FINGER_BONE_MAP) {
      const entry = this.boneEntries.get(rigName);
      if (entry) {
        this.fingerEntries.push({ binIdx, entry, isRight, isThumb });
      }
    }

    // Build sorted physics chains (cap to 28 representative chains across hair/bang/ribbon/hem/lace)
    const chains = [];
    for (const [key, segs] of springBuckets.entries()) {
      segs.sort((a, b) => a.segIdx - b.segIdx);
      chains.push({
        key,
        phase: chains.length * 0.61,
        angleX: 0,
        velX: 0,
        angleZ: 0,
        velZ: 0,
        segments: segs
      });
      if (chains.length >= 28) break;
    }
    this.springChains = chains;
    this.attached = true;
  }

  detach() {
    this._resetRigToRest();
    this.modelRoot = null;
    this.boneEntries.clear();
    this.morphMeshes = [];
    this.morphCount = 0;
    this.fingerEntries = [];
    this.springChains = [];
    this.attached = false;
  }

  dispose() {
    this._teardownAudio();
    this.detach();
    this.loaded = false;
  }

  _resetRigToRest() {
    for (const entry of this.boneEntries.values()) {
      entry.bone.position.copy(entry.restPos);
      entry.bone.quaternion.copy(entry.restQuat);
    }
    for (let i = 0; i < this.morphMeshes.length; i++) {
      this.morphMeshes[i].inf.fill(0);
    }
  }

  playIntroEmote() {
    if (!this.loaded) return;
    AudioDirector.stopBgm();
    this.mode = 'EMOTE';
    this.currentTimeSec = 0;
    this.currentFrame = 0;
    this.perfStartMs = performance.now();
    this.audioSynced = false;

    if (this.audioEl) {
      this.audioEl.muted = AudioDirector.isMuted();
      this.audioEl.volume = GraphicsVolume();
      try {
        this.audioEl.currentTime = 0;
      } catch (_) {}

      if (AudioDirector.isMuted()) {
        this.pendingAudioSync = true;
      } else {
        const playPromise = this.audioEl.play();
        if (playPromise && typeof playPromise.then === 'function') {
          playPromise
            .then(() => {
              this.audioSynced = !this.audioEl.paused && !this.audioEl.muted;
              this.pendingAudioSync = !this.audioSynced;
              this._emitStateChange();
            })
            .catch(() => {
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
    if (!this.audioEl || this.mode !== 'EMOTE') return;
    const muted = AudioDirector.isMuted();
    this.audioEl.muted = muted;
    this.audioEl.volume = GraphicsVolume();
    if (muted) {
      this.audioSynced = false;
      this.pendingAudioSync = true;
      return;
    }

    AudioDirector.stopBgm();
    try {
      const targetTime = clamp(this.currentTimeSec, 0, Math.max(0, this.durationSec - 0.05));
      if (Math.abs((this.audioEl.currentTime || 0) - targetTime) > 0.06) {
        this.audioEl.currentTime = targetTime;
      }
      const p = this.audioEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          this.audioSynced = !this.audioEl.paused && !this.audioEl.muted;
          this.pendingAudioSync = false;
          this._emitStateChange();
        }).catch(() => {});
      }
    } catch (_) {}
  }

  enterIdleMode() {
    this.mode = 'IDLE';
    this.audioSynced = false;
    if (this.audioEl) {
      try {
        this.audioEl.pause();
      } catch (_) {}
    }
    this._emitStateChange();
  }

  handleTap() {
    if (this.mode === 'EMOTE' && this.pendingAudioSync && !AudioDirector.isMuted()) {
      this.syncAudioOnUserGesture();
      return this.mode;
    }
    this.playIntroEmote();
    return this.mode;
  }

  toggleEmoteIdle() {
    if (this.mode === 'EMOTE') {
      this.enterIdleMode();
    } else {
      this.playIntroEmote();
    }
    return this.mode;
  }

  _sampleBoneQuat(f0, f1, alpha, boneIdx, out) {
    const stride = this.boneCount * 4;
    const i0 = f0 * stride + boneIdx * 4;
    const i1 = f1 * stride + boneIdx * 4;
    _qA.set(this.quats[i0], this.quats[i0 + 1], this.quats[i0 + 2], this.quats[i0 + 3]);
    _qB.set(this.quats[i1], this.quats[i1 + 1], this.quats[i1 + 2], this.quats[i1 + 3]);
    if (_qA.dot(_qB) < 0) _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
    return out.copy(_qA).slerp(_qB, alpha).normalize();
  }

  _applyDirTargetWithParent(entry, qParentModel, targetDirModel, maxAngleRad, blendRate, outAppliedModel) {
    if (!entry) {
      outAppliedModel.copy(qParentModel);
      return;
    }
    _qDefaultModel.multiplyQuaternions(qParentModel, entry.restQuat);
    _vDir.copy(_upY).applyQuaternion(_qDefaultModel).normalize();
    _qSwing.setFromUnitVectors(_vDir, targetDirModel);

    // Clamp world swing angle safely so shoulders/elbows stay anatomical
    const w = clamp(_qSwing.w, -1, 1);
    const angle = 2 * Math.acos(Math.abs(w));
    if (angle > maxAngleRad && angle > 1e-4) {
      const ratio = maxAngleRad / angle;
      _qC.identity().slerp(_qSwing, ratio);
      _qSwing.copy(_qC);
    }

    _qC.multiplyQuaternions(_qSwing, _qDefaultModel);
    _qA.copy(qParentModel).invert();
    _qTargetLocal.multiplyQuaternions(_qA, _qC).normalize();
    entry.bone.quaternion.slerp(_qTargetLocal, blendRate);
    outAppliedModel.multiplyQuaternions(qParentModel, entry.bone.quaternion);
  }

  _applyLocalEulerDelta(entry, qParentModel, rx, ry, rz, blendRate, outAppliedModel) {
    if (!entry) {
      outAppliedModel.copy(qParentModel);
      return;
    }
    _eTmp.set(rx, ry, rz, 'XYZ');
    _qDelta.setFromEuler(_eTmp);
    _qTargetLocal.multiplyQuaternions(entry.restQuat, _qDelta).normalize();
    entry.bone.quaternion.slerp(_qTargetLocal, blendRate);
    outAppliedModel.multiplyQuaternions(qParentModel, entry.bone.quaternion);
  }

  update(dt, dragVelY = 0) {
    if (!this.attached) return;
    const clampedDt = clamp(dt || 0.016, 0.001, 0.05);
    const slerpT = 1 - Math.exp(-14 * clampedDt);
    this.elapsedIdle += clampedDt;

    this.smoothCursorX = THREE.MathUtils.lerp(this.smoothCursorX, this.cursorX, 1 - Math.exp(-8 * clampedDt));
    this.smoothCursorY = THREE.MathUtils.lerp(this.smoothCursorY, this.cursorY, 1 - Math.exp(-8 * clampedDt));

    // Advance emote timeline locked to OGG currentTime when audio is playing cleanly
    if (this.mode === 'EMOTE' && this.loaded && this.frameCount > 1) {
      if (this.audioEl && !this.audioEl.paused && !this.audioEl.muted && Number.isFinite(this.audioEl.currentTime)) {
        this.currentTimeSec = this.audioEl.currentTime;
        this.audioSynced = true;
        this.pendingAudioSync = false;
      } else {
        this.audioSynced = false;
        this.currentTimeSec = (performance.now() - this.perfStartMs) / 1000;
      }

      if (this.currentTimeSec >= this.durationSec) {
        this.currentTimeSec = this.durationSec;
        this.enterIdleMode();
      }
    }

    const targetWeight = this.mode === 'EMOTE' ? 1.0 : 0.0;
    this.emoteWeight = THREE.MathUtils.lerp(this.emoteWeight, targetWeight, 1 - Math.exp(-6.5 * clampedDt));

    const ew = this.emoteWeight;
    const iw = 1.0 - ew;

    const frameFloat = this.loaded ? clamp(this.currentTimeSec * this.fps, 0, Math.max(0, this.frameCount - 1)) : 0;
    const f0 = Math.floor(frameFloat);
    const f1 = Math.min(Math.max(0, this.frameCount - 1), f0 + 1);
    const alpha = frameFloat - f0;
    this.currentFrame = f0;

    // 1. Mix Hips root & sway
    const rootEntry = this.boneEntries.get('Root');
    const hipsEntry = this.boneEntries.get('mixamorig:Hips');
    const qRootModel = rootEntry ? rootEntry.restModelQuat : _qParentModel.identity();
    _qHipsModel.copy(qRootModel);

    let hipVelX = 0;
    if (hipsEntry) {
      let dx = 0;
      let dy = 0;
      let dz = 0;
      if (this.loaded && ew > 0.01) {
        const s0 = f0 * 3;
        const s1 = f1 * 3;
        const sx = THREE.MathUtils.lerp(this.sways[s0], this.sways[s1], alpha);
        const sy = THREE.MathUtils.lerp(this.sways[s0 + 1], this.sways[s1 + 1], alpha);
        const sz = THREE.MathUtils.lerp(this.sways[s0 + 2], this.sways[s1 + 2], alpha);
        dx = clamp((sx - this.refSway.x) * 0.08, -0.036, 0.036) * ew;
        dy = clamp(sy * 0.022, -0.008, 0.014) * ew;
        dz = clamp(sz, -0.012, 0.012) * ew;
      }
      // Subtle idle weight shift
      dx += Math.sin(this.elapsedIdle * 1.15) * 0.008 * iw;
      dy += Math.sin(this.elapsedIdle * 2.1) * 0.003 * iw;

      hipsEntry.bone.position.set(
        hipsEntry.restPos.x - dx,
        hipsEntry.restPos.y + dy,
        hipsEntry.restPos.z + dz
      );
      hipVelX = (dx - this.prevHipX) / clampedDt;
      this.prevHipX = dx;

      this._applyLocalEulerDelta(
        hipsEntry,
        qRootModel,
        0,
        clamp(dx * 1.4 + this.smoothCursorX * 0.04 * iw, -0.10, 0.10),
        clamp(-dx * 0.7, -0.06, 0.06),
        slerpT,
        _qHipsModel
      );
    }

    // 2. Spine (35% Waist_Flex + 65% mixamorig:Spine) & Chest (40% Spine1 + 60% Spine2)
    let spPitch = 0;
    let spYaw = 0;
    let spRoll = 0;
    let chPitch = 0;
    let chYaw = 0;
    let chRoll = 0;

    if (this.loaded && ew > 0.01) {
      this._sampleBoneQuat(f0, f1, alpha, 0, _qA);
      _v1.copy(_upY).applyQuaternion(_qA);
      _v2.copy(_unitZ).applyQuaternion(_qA);
      spRoll = clamp(Math.atan2(-_v1.x, Math.max(0.55, _v1.y)) * 0.42, -0.22, 0.22) * ew;
      spPitch = clamp(-_v1.z * 0.25, -0.14, 0.14) * ew;
      spYaw = clamp(Math.atan2(_v2.x, Math.max(0.45, Math.abs(_v2.z))) * 0.35, -0.18, 0.18) * ew;

      this._sampleBoneQuat(f0, f1, alpha, 1, _qA);
      _v1.copy(_upY).applyQuaternion(_qA);
      _v2.copy(_unitZ).applyQuaternion(_qA);
      chRoll = clamp(Math.atan2(-_v1.x, Math.max(0.55, _v1.y)) * 0.48, -0.22, 0.22) * ew;
      chPitch = clamp(-_v1.z * 0.28, -0.16, 0.16) * ew;
      chYaw = clamp(Math.atan2(_v2.x, Math.max(0.45, Math.abs(_v2.z))) * 0.38, -0.22, 0.22) * ew;
    }

    const idleSway = Math.sin(this.elapsedIdle * 1.15) * 0.024 * iw;
    spRoll += idleSway * 0.6;
    chRoll -= idleSway * 0.4;
    chYaw += this.smoothCursorX * 0.04 * iw;

    _qCur.copy(_qHipsModel);
    this._applyLocalEulerDelta(this.boneEntries.get('Waist_Flex'), _qCur, spPitch * 0.35, spYaw * 0.35, spRoll * 0.35, slerpT, _qCur);
    this._applyLocalEulerDelta(this.boneEntries.get('mixamorig:Spine'), _qCur, spPitch * 0.65, spYaw * 0.65, spRoll * 0.65, slerpT, _qCur);
    this._applyLocalEulerDelta(this.boneEntries.get('mixamorig:Spine1'), _qCur, chPitch * 0.40, chYaw * 0.40, chRoll * 0.40, slerpT, _qCur);
    this._applyLocalEulerDelta(this.boneEntries.get('mixamorig:Spine2'), _qCur, chPitch * 0.60, chYaw * 0.60, chRoll * 0.60, slerpT, _qCur);

    _qSpine2Model.copy(_qCur);
    const breathAngle = Math.sin(this.elapsedIdle * 2.15) * (0.014 * ew + 0.026 * iw);
    this._applyLocalEulerDelta(this.boneEntries.get('Chest_Breath'), _qSpine2Model, breathAngle, 0, 0, slerpT, _qCur);

    // 3. Neck (50% Neck + 50% Neck_Upper) & Head
    let nkPitch = 0;
    let nkYaw = 0;
    let nkRoll = 0;
    let hdPitch = -this.smoothCursorY * 0.055;
    let hdYaw = this.smoothCursorX * 0.105;
    let hdRoll = Math.sin(this.elapsedIdle * 0.9) * 0.03 * iw;

    if (this.loaded && ew > 0.01) {
      this._sampleBoneQuat(f0, f1, alpha, 2, _qA);
      _v1.copy(_upY).applyQuaternion(_qA);
      nkRoll = clamp(-_v1.x * 0.32, -0.20, 0.20) * ew;
      nkPitch = clamp(-_v1.z * 0.26, -0.18, 0.18) * ew;
      nkYaw = clamp(-_qA.y * 0.65, -0.24, 0.24) * ew;

      this._sampleBoneQuat(f0, f1, alpha, 3, _qB);
      _v1.copy(_upY).applyQuaternion(_qB);
      _v2.copy(_unitX).applyQuaternion(_qB);
      hdYaw += clamp(-_v1.x * 0.36, -0.26, 0.26) * ew;
      hdPitch += clamp((Math.abs(_v1.z) - 0.85) * -0.38, -0.16, 0.16) * ew;
      hdRoll += clamp(Math.atan2(_v2.y, Math.max(0.45, Math.abs(_v2.x))) * 0.42, -0.22, 0.22) * ew;
    }

    this._applyLocalEulerDelta(this.boneEntries.get('mixamorig:Neck'), _qCur, nkPitch * 0.5, nkYaw * 0.5, nkRoll * 0.5, slerpT, _qCur);
    this._applyLocalEulerDelta(this.boneEntries.get('Neck_Upper'), _qCur, nkPitch * 0.5, nkYaw * 0.5, nkRoll * 0.5, slerpT, _qCur);
    this._applyLocalEulerDelta(this.boneEntries.get('mixamorig:Head'), _qCur, hdPitch, hdYaw, hdRoll, slerpT, _qCur);

    const headVelYaw = (hdYaw - this.prevHeadYaw) / clampedDt;
    const headVelRoll = (hdRoll - this.prevHeadRoll) / clampedDt;
    this.prevHeadYaw = hdYaw;
    this.prevHeadRoll = hdRoll;

    // 4. Arms, Forearms & Wrists (Hierarchy-accurate model-space swing delta)
    this._updateArmChain('Left', 4, 5, 6, _qSpine2Model, f0, f1, alpha, ew, slerpT);
    this._updateArmChain('Right', 7, 8, 9, _qSpine2Model, f0, f1, alpha, ew, slerpT);

    // 5. 30 Finger Bones (natural Idol curve in Idle, live RPXM curl in Emote)
    this._updateFingers(f0, f1, alpha, ew, slerpT);

    // 6. 36 Morph Targets (1:1 RPXM blendshapes + eyeLook* cursor gaze + natural blinks)
    this._updateMorphs(f0, f1, alpha, ew, clampedDt);

    // 7. Secondary spring-damper physics on Phys_Hair/Bang/FrontRibbon/JacketHem/SleeveLace
    this._updateSpringPhysics(clampedDt, headVelYaw, headVelRoll, hipVelX, dragVelY);
  }

  _updateArmChain(side, binUpper, binLower, binHand, qSpine2Model, f0, f1, alpha, ew, slerpT) {
    const signX = side === 'Left' ? 1 : -1;
    const shoulderEntry = this.boneEntries.get(`mixamorig:${side}Shoulder`);
    const upperEntry = this.boneEntries.get(`mixamorig:${side}Arm`);
    const lowerEntry = this.boneEntries.get(`mixamorig:${side}ForeArm`);
    const handEntry = this.boneEntries.get(`mixamorig:${side}Hand`);

    _qShoulderModel.copy(qSpine2Model);
    if (shoulderEntry) {
      _qShoulderModel.multiply(shoulderEntry.restQuat);
    }

    // Relaxed natural Idol posture (elbows tucked cleanly, forearms slightly forward — zero A-pose)
    _v1.set(signX * 0.12, -0.97, 0.18).normalize();
    _v2.set(signX * -0.18, -0.80, 0.57).normalize();

    if (this.loaded && ew > 0.01) {
      // Upper arm target direction (keep beside torso unless intentionally raised above chest height)
      this._sampleBoneQuat(f0, f1, alpha, binUpper, _qA);
      _v3.copy(_upY).applyQuaternion(_qA);
      const isRaised = _v3.y > -0.12;
      const raiseBias = isRaised ? 0.82 : 0.34;
      const ux = isRaised
        ? clamp(-_v3.x, signX * 0.10, signX * 0.88)
        : clamp(-_v3.x * 0.52, signX * 0.10, signX * 0.42);
      const uy = isRaised ? clamp(_v3.y, -0.96, 0.85) : clamp(_v3.y - 0.38, -0.97, -0.58);
      const uz = clamp(-_v3.z + 0.22, -0.10, 0.65);
      _vTargetDir.set(ux, uy, uz).normalize();
      _v1.lerpVectors(_v1, _vTargetDir, ew * raiseBias);
      _v1.x = signX > 0 ? Math.max(_v1.x, 0.10) : Math.min(_v1.x, -0.10);
      _v1.normalize();

      // Forearm target direction (gently bent forward & inward so hands frame comfortably near waist)
      this._sampleBoneQuat(f0, f1, alpha, binLower, _qB);
      _v3.copy(_upY).applyQuaternion(_qB);
      const fx = clamp(-_v3.x * 0.82 - signX * 0.16, -0.90, 0.90);
      const fy = _v3.y;
      const fz = clamp(-_v3.z + 0.48, 0.24, 0.88);
      _vTargetDir.set(fx, fy, fz).normalize();
      _v2.lerpVectors(_v2, _vTargetDir, ew * 0.78);
      _v2.normalize();
    }

    this._applyDirTargetWithParent(upperEntry, _qShoulderModel, _v1, 1.32, slerpT, _qUpperModel);

    // Guard elbow hyperextension relative to upper arm
    if (_v1.dot(_v2) < -0.58) {
      _v2.addScaledVector(_v1, 0.32).normalize();
    }

    this._applyDirTargetWithParent(lowerEntry, _qUpperModel, _v2, 1.85, slerpT, _qLowerModel);

    if (handEntry) {
      let wx = 0.04;
      let wy = 0;
      let wz = signX * -0.06;
      if (this.loaded && ew > 0.01) {
        this._sampleBoneQuat(f0, f1, alpha, binHand, _qC);
        _v3.copy(_upY).applyQuaternion(_qC);
        wz += clamp(-_v3.x * 0.38, -0.45, 0.45) * ew;
        wx += clamp(-_v3.z * 0.32, -0.42, 0.42) * ew;
        wy += clamp(_qC.y * 0.45, -0.40, 0.40) * ew;
      }
      this._applyLocalEulerDelta(handEntry, _qLowerModel, wx, wy, wz, slerpT, _qA);
    }
  }

  _updateFingers(f0, f1, alpha, ew, slerpT) {
    if (!this.fingerEntries.length) return;
    for (let i = 0; i < this.fingerEntries.length; i++) {
      const { binIdx, entry, isRight, isThumb } = this.fingerEntries[i];
      let curl = isThumb ? 0.16 : 0.24;
      if (this.loaded && ew > 0.01) {
        this._sampleBoneQuat(f0, f1, alpha, binIdx, _qA);
        const angle = 2 * Math.acos(clamp(Math.abs(_qA.w), 0, 1));
        const emoteCurl = clamp(angle * 0.38, 0.05, isThumb ? 0.55 : 0.78);
        curl = THREE.MathUtils.lerp(curl, emoteCurl, ew);
      }
      const dirSign = isRight ? 1 : -1;
      const thumbSign = isThumb ? -0.75 : 1.0;
      _qDelta.setFromAxisAngle(_unitZ, dirSign * thumbSign * curl);
      _qTargetLocal.multiplyQuaternions(entry.restQuat, _qDelta).normalize();
      entry.bone.quaternion.slerp(_qTargetLocal, slerpT);
    }
  }

  _updateMorphs(f0, f1, alpha, ew, dt) {
    if (!this.morphMeshes.length) return;

    // Blink scheduler for Idle mode
    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && !this.isBlinking) {
      this.isBlinking = true;
      this.blinkProgress = 0;
      this.blinkTimer = 3.0 + Math.random() * 2.0;
    }
    let idleBlink = 0;
    if (this.isBlinking) {
      this.blinkProgress += dt / 0.14;
      if (this.blinkProgress >= 1) {
        this.isBlinking = false;
      } else {
        idleBlink = Math.sin(this.blinkProgress * Math.PI);
      }
    }

    let bBlinkL = idleBlink;
    let bBlinkR = idleBlink;
    let bJaw = 0;
    let bSmileL = 0.22;
    let bSmileR = 0.22;
    let bBrowIn = 0.06;
    let bBrowOutL = 0.06;
    let bBrowOutR = 0.06;

    if (this.loaded && ew > 0.01) {
      const i0 = f0 * this.blendCount;
      const i1 = f1 * this.blendCount;
      for (let k = 0; k < 8 && k < this.blendCount; k++) {
        this.currentBlends[k] = THREE.MathUtils.lerp(this.blends[i0 + k], this.blends[i1 + k], alpha);
      }
      bBlinkL = THREE.MathUtils.lerp(idleBlink, clamp(this.currentBlends[0], 0, 1), ew);
      bBlinkR = THREE.MathUtils.lerp(idleBlink, clamp(this.currentBlends[1], 0, 1), ew);
      bJaw = clamp(this.currentBlends[2], 0, 0.92) * ew;
      bSmileL = THREE.MathUtils.lerp(0.22, clamp(this.currentBlends[3], 0, 1), ew);
      bSmileR = THREE.MathUtils.lerp(0.22, clamp(this.currentBlends[4], 0, 1), ew);
      bBrowIn = THREE.MathUtils.lerp(0.06, clamp(this.currentBlends[5], 0, 1), ew);
      bBrowOutL = THREE.MathUtils.lerp(0.06, clamp(this.currentBlends[6], 0, 1), ew);
      bBrowOutR = THREE.MathUtils.lerp(0.06, clamp(this.currentBlends[7], 0, 1), ew);
    }

    const lookRight = clamp(this.smoothCursorX, 0, 1) * 0.55;
    const lookLeft = clamp(-this.smoothCursorX, 0, 1) * 0.55;
    const lookUp = clamp(-this.smoothCursorY, 0, 1) * 0.45;
    const lookDown = clamp(this.smoothCursorY, 0, 1) * 0.45;

    const lerpRate = 1 - Math.exp(-16 * dt);
    for (let i = 0; i < this.morphMeshes.length; i++) {
      const { inf, idx } = this.morphMeshes[i];
      if (idx.eyeBlinkLeft !== undefined) inf[idx.eyeBlinkLeft] = THREE.MathUtils.lerp(inf[idx.eyeBlinkLeft] || 0, bBlinkL, lerpRate);
      if (idx.eyeBlinkRight !== undefined) inf[idx.eyeBlinkRight] = THREE.MathUtils.lerp(inf[idx.eyeBlinkRight] || 0, bBlinkR, lerpRate);
      if (idx.jawOpen !== undefined) inf[idx.jawOpen] = THREE.MathUtils.lerp(inf[idx.jawOpen] || 0, bJaw, lerpRate);
      if (idx.viseme_aa !== undefined) inf[idx.viseme_aa] = THREE.MathUtils.lerp(inf[idx.viseme_aa] || 0, bJaw * 0.35, lerpRate);
      if (idx.mouthSmileLeft !== undefined) inf[idx.mouthSmileLeft] = THREE.MathUtils.lerp(inf[idx.mouthSmileLeft] || 0, bSmileL, lerpRate);
      if (idx.mouthSmileRight !== undefined) inf[idx.mouthSmileRight] = THREE.MathUtils.lerp(inf[idx.mouthSmileRight] || 0, bSmileR, lerpRate);
      if (idx.browInnerUp !== undefined) inf[idx.browInnerUp] = THREE.MathUtils.lerp(inf[idx.browInnerUp] || 0, bBrowIn, lerpRate);
      if (idx.browOuterUpLeft !== undefined) inf[idx.browOuterUpLeft] = THREE.MathUtils.lerp(inf[idx.browOuterUpLeft] || 0, bBrowOutL, lerpRate);
      if (idx.browOuterUpRight !== undefined) inf[idx.browOuterUpRight] = THREE.MathUtils.lerp(inf[idx.browOuterUpRight] || 0, bBrowOutR, lerpRate);

      if (idx.eyeLookLeft !== undefined) inf[idx.eyeLookLeft] = THREE.MathUtils.lerp(inf[idx.eyeLookLeft] || 0, lookLeft, lerpRate);
      if (idx.eyeLookRight !== undefined) inf[idx.eyeLookRight] = THREE.MathUtils.lerp(inf[idx.eyeLookRight] || 0, lookRight, lerpRate);
      if (idx.eyeLookUp !== undefined) inf[idx.eyeLookUp] = THREE.MathUtils.lerp(inf[idx.eyeLookUp] || 0, lookUp, lerpRate);
      if (idx.eyeLookDown !== undefined) inf[idx.eyeLookDown] = THREE.MathUtils.lerp(inf[idx.eyeLookDown] || 0, lookDown, lerpRate);
    }
  }

  _updateSpringPhysics(dt, headVelYaw, headVelRoll, hipVelX, dragVelY) {
    if (!this.springChains.length) return;
    const stiffness = 42.0;
    const damping = 8.5;
    const t = this.elapsedIdle;

    for (let c = 0; c < this.springChains.length; c++) {
      const ch = this.springChains[c];
      const breezeX = Math.sin(t * 1.9 + ch.phase) * 0.042 + Math.sin(t * 3.1 + ch.phase * 1.4) * 0.015;
      const breezeZ = Math.cos(t * 1.6 + ch.phase) * 0.032;

      const impulseZ = clamp(-dragVelY * 0.055 - hipVelX * 0.45 - headVelYaw * 0.04 - headVelRoll * 0.06, -0.35, 0.35);
      const impulseX = clamp(Math.abs(dragVelY) * 0.02 + Math.abs(hipVelX) * 0.18, 0, 0.18);

      const accX = -stiffness * (ch.angleX - breezeX - impulseX) - damping * ch.velX;
      const accZ = -stiffness * (ch.angleZ - breezeZ - impulseZ) - damping * ch.velZ;
      ch.velX += accX * dt;
      ch.velZ += accZ * dt;
      ch.angleX = clamp(ch.angleX + ch.velX * dt, -0.24, 0.24);
      ch.angleZ = clamp(ch.angleZ + ch.velZ * dt, -0.24, 0.24);

      const segs = ch.segments;
      for (let s = 0; s < segs.length; s++) {
        const seg = segs[s];
        const falloff = 0.42 + (s / Math.max(1, segs.length - 1)) * 0.58;
        _eTmp.set(ch.angleX * falloff, 0, ch.angleZ * falloff, 'XYZ');
        _qDelta.setFromEuler(_eTmp);
        seg.bone.quaternion.multiplyQuaternions(seg.restQuat, _qDelta);
      }
    }
  }

  getState() {
    return {
      loaded: this.loaded,
      attached: this.attached,
      mode: this.mode,
      frame: this.currentFrame,
      frameCount: this.frameCount,
      fps: this.fps,
      durationSec: Number(this.durationSec.toFixed(2)),
      audioTime: Number(this.currentTimeSec.toFixed(3)),
      audioSynced: this.audioSynced,
      pendingAudioSync: this.pendingAudioSync,
      morphCount: this.morphCount,
      springChainCount: this.springChains.length,
      jawOpen: Number((this.currentBlends[2] || 0).toFixed(3)),
      smileLeft: Number((this.currentBlends[3] || 0).toFixed(3))
    };
  }
}

function GraphicsVolume() {
  try {
    const raw = localStorage.getItem('rapsonyx_settings');
    if (raw) {
      const s = JSON.parse(raw);
      return Number(s.masterVolume ?? 0.85) * Number(s.bgmVolume ?? 0.85);
    }
  } catch (_) {}
  return 0.78;
}
