/**
 * RAPSONYX Half-Body Interactive Lobby Emote Player (RPXM_v1 + OGG 0ms Sync)
 * - Parses binary RPXM_v1 (v2_clean choreography) once into Float32Arrays
 * - Prunes unused morph targets (36 -> 8) & freezes non-essential bones for smooth 60 FPS
 * - Builds normalized boneMap across SkinnedMesh.skeleton.bones (40/40 bones bound)
 * - Enforces relaxed Idle Manis pose (anti A-pose, zero elbow pinch, gentle downward head nod)
 * - Smooth desktop pointer & mobile tap Head (Neck 35% + Head 65%) + Eye tracking (4s touch recenter)
 */

import * as THREE from 'three';
import { AssetRegistry } from '../core/AssetRegistry.js';
import { AudioDirector } from '../core/AudioDirector.js';
import { EventBus } from '../core/EventBus.js';

const EXPECTED_MAGIC = 'RPXM';
const KEPT_MORPH_NAMES = Object.freeze([
  'eyeBlinkLeft',
  'eyeBlinkRight',
  'mouthSmileLeft',
  'mouthSmileRight',
  'eyeLookLeft',
  'eyeLookRight',
  'eyeLookUp',
  'eyeLookDown'
]);
const LOCKED_MOUTH_KEY_RE = /^(?:jawOpen|jawForward|jawLeft|jawRight|mouthFunnel|mouthPucker|mouthOpen|viseme_.*)$/i;

function normalizeBoneName(name) {
  return String(name || '').toLowerCase().replace(/^mixamorig:?/, '').replace(/[^a-z0-9]/g, '');
}

const FINGER_BONE_MAP = Object.freeze([
  [10, ['LeftHandThumb1', 'L_Thumb1'], false, true],
  [11, ['LeftHandThumb2', 'L_Thumb2'], false, true],
  [12, ['LeftHandThumb3', 'L_Thumb3'], false, true],
  [13, ['LeftHandIndex1', 'L_Index1'], false, false],
  [14, ['LeftHandIndex2', 'L_Index2'], false, false],
  [15, ['LeftHandIndex3', 'L_Index3'], false, false],
  [16, ['LeftHandMiddle1', 'L_Middle1'], false, false],
  [17, ['LeftHandMiddle2', 'L_Middle2'], false, false],
  [18, ['LeftHandMiddle3', 'L_Middle3'], false, false],
  [19, ['LeftHandRing1', 'L_Ring1'], false, false],
  [20, ['LeftHandRing2', 'L_Ring2'], false, false],
  [21, ['LeftHandRing3', 'L_Ring3'], false, false],
  [22, ['LeftHandPinky1', 'L_Pinky1'], false, false],
  [23, ['LeftHandPinky2', 'L_Pinky2'], false, false],
  [24, ['LeftHandPinky3', 'L_Pinky3'], false, false],
  [25, ['RightHandThumb1', 'R_Thumb1'], true, true],
  [26, ['RightHandThumb2', 'R_Thumb2'], true, true],
  [27, ['RightHandThumb3', 'R_Thumb3'], true, true],
  [28, ['RightHandIndex1', 'R_Index1'], true, false],
  [29, ['RightHandIndex2', 'R_Index2'], true, false],
  [30, ['RightHandIndex3', 'R_Index3'], true, false],
  [31, ['RightHandMiddle1', 'R_Middle1'], true, false],
  [32, ['RightHandMiddle2', 'R_Middle2'], true, false],
  [33, ['RightHandMiddle3', 'R_Middle3'], true, false],
  [34, ['RightHandRing1', 'R_Ring1'], true, false],
  [35, ['RightHandRing2', 'R_Ring2'], true, false],
  [36, ['RightHandRing3', 'R_Ring3'], true, false],
  [37, ['RightHandPinky1', 'R_Pinky1'], true, false],
  [38, ['RightHandPinky2', 'R_Pinky2'], true, false],
  [39, ['RightHandPinky3', 'R_Pinky3'], true, false]
]);

// Reusable module-level scratch math objects (zero GC pressure in 60 FPS loop)
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qC = new THREE.Quaternion();
const _qDelta = new THREE.Quaternion();
const _qSplit = new THREE.Quaternion();
const _qExtra = new THREE.Quaternion();
const _qTargetLocal = new THREE.Quaternion();
const _qIdentity = new THREE.Quaternion();
const _eTmp = new THREE.Euler(0, 0, 0, 'XYZ');
const _eExtra = new THREE.Euler(0, 0, 0, 'XYZ');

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

    // Timeline, audio sync & fade envelope
    this.audioEl = null;
    this.audioUrl = null;
    this.audioGestureUnlocked = false;
    this.currentTimeSec = 0;
    this.currentFrame = 0;
    this.lastFallbackNowMs = 0;
    this.audioSynced = false;
    this.pendingAudioSync = false;
    this.fadeInSec = 1.8;
    this.fadeOutTailSec = 2.0;
    this.stoppingFade = false;
    this.stopFadeTimer = 0;
    this.stopFadeDuration = 0.35;
    this.stopFadeStartVol = 0;
    this._unsubMute = null;
    this._onStateChangeCb = null;

    // Rig, mixer, skeleton & morph references (all cached once at attach)
    this._loadPromise = null;
    this.modelRoot = null;
    this.animationMixer = null;
    this._savedMixerScale = 1;
    this.boneMap = new Map();
    this.allBoneEntries = [];
    this.coreBones = {};
    this.boundBoneCount = 0;
    this.activeBoneCount = 0;
    this.frozenBoneCount = 0;
    this.skinnedMeshes = [];
    this.morphMeshes = [];
    this.morphCount = 0;
    this.prunedMorphCount = 0;
    this.fingerEntries = [];

    // Desktop + Mobile Head/Eye Gaze Tracking (+X right, +Y up)
    this.targetGazeX = 0;
    this.targetGazeY = 0;
    this.smoothGazeX = 0;
    this.smoothGazeY = 0;
    this.isTouchGaze = false;
    this.lastTouchGazeMs = 0;

    // Idle facial automation
    this.elapsedIdle = 0;
    this.blinkTimer = 3.6;
    this.isBlinking = false;
    this.blinkProgress = 0;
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

  setGazeTarget(nx = 0, ny = 0, { isTouch = false } = {}) {
    this.targetGazeX = clamp(Number(nx) || 0, -1, 1);
    this.targetGazeY = clamp(Number(ny) || 0, -1, 1);
    if (isTouch) {
      this.isTouchGaze = true;
      this.lastTouchGazeMs = performance.now();
    } else {
      this.isTouchGaze = false;
    }
  }

  setCursorNormalized(nx = 0, ny = 0) {
    this.setGazeTarget(nx, -ny, { isTouch: false });
  }

  async loadEmote(binAlias = 'lobby_emote_intro_bin', audioAlias = 'lobby_emote_intro_ogg') {
    if (this.loaded) return true;
    if (this._loadPromise) return this._loadPromise;
    this._loadPromise = (async () => {
      const [binBuf, oggUrl] = await Promise.all([
        AssetRegistry.fetchAssetArrayBuffer(binAlias, { saveToCache: true, pinned: true, packId: 'starter_pack' }),
        AssetRegistry.getBlobUrl(audioAlias, 'audio/ogg').catch(() => AssetRegistry.toCdnUrl(audioAlias))
      ]);

      this._parseRpxmBinary(binBuf);
      this._setupAudioElement(oggUrl);
      this.loaded = true;
      return true;
    })().catch((err) => {
      this._loadPromise = null;
      throw err;
    });
    return this._loadPromise;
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
      const swBase = f * 3;
      sways[swBase] = dv.getInt16(swOff, true) / 1000.0;
      sways[swBase + 1] = dv.getInt16(swOff + 2, true) / 1000.0;
      sways[swBase + 2] = dv.getInt16(swOff + 4, true) / 1000.0;
    }

    this.quats = quats;
    this.blends = blends;
    this.sways = sways;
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
    el.volume = 0;
    el.addEventListener('ended', () => {
      this.audioSynced = false;
      this.pendingAudioSync = false;
      this.stoppingFade = false;
      el.volume = 0;
      if (this.mode === 'EMOTE') {
        this.mode = 'IDLE';
        this._syncMixerPauseState();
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
        this.lastFallbackNowMs = performance.now();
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
    this.stoppingFade = false;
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

  optimizeHalfBodyRig(modelRoot) {
    if (!modelRoot) return { morphCount: 0, prunedMorphs: 0 };
    let maxMorphCount = 0;
    let totalPruned = 0;

    modelRoot.traverse((obj) => {
      if (!obj.isMesh || !obj.geometry) return;
      const geom = obj.geometry;
      const dict = obj.morphTargetDictionary;
      const posAttrs = geom.morphAttributes?.position;
      if (!dict || !Array.isArray(posAttrs) || posAttrs.length === 0) return;

      const prevCount = posAttrs.length;
      const keptAttrs = [];
      for (let i = 0; i < KEPT_MORPH_NAMES.length; i++) {
        const name = KEPT_MORPH_NAMES[i];
        const origIdx = dict[name];
        if (origIdx !== undefined && posAttrs[origIdx]) {
          const attr = posAttrs[origIdx];
          attr.name = name;
          keptAttrs.push(attr);
        }
      }

      if (keptAttrs.length > 0 && keptAttrs.length < prevCount) {
        totalPruned += prevCount - keptAttrs.length;
        geom.morphAttributes.position = keptAttrs;
        if (geom.morphAttributes.normal) delete geom.morphAttributes.normal;
        if (geom.morphAttributes.tangent) delete geom.morphAttributes.tangent;
        obj.updateMorphTargets();
        if (Array.isArray(obj.morphTargetInfluences)) {
          obj.morphTargetInfluences.fill(0);
        }
        maxMorphCount = Math.max(maxMorphCount, keptAttrs.length);
      } else {
        if (geom.morphAttributes?.normal) delete geom.morphAttributes.normal;
        if (geom.morphAttributes?.tangent) delete geom.morphAttributes.tangent;
        maxMorphCount = Math.max(maxMorphCount, Object.keys(dict).length);
      }
    });

    this.prunedMorphCount = totalPruned;
    this.morphCount = maxMorphCount;
    return { morphCount: maxMorphCount, prunedMorphs: totalPruned };
  }

  _registerBone(boneObj) {
    if (!boneObj || !boneObj.name) return;
    const key = normalizeBoneName(boneObj.name);
    if (!key || this.boneMap.has(key)) return;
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

  _syncMixerPauseState() {
    if (!this.animationMixer) return;
    this.animationMixer.timeScale = this.mode === 'EMOTE' ? 0 : this._savedMixerScale;
  }

  attach(modelRoot, animationMixer = null) {
    this.detach();
    if (!modelRoot) return;
    this.optimizeHalfBodyRig(modelRoot);
    this.modelRoot = modelRoot;
    this.animationMixer = animationMixer;
    if (animationMixer) {
      this._savedMixerScale = Number.isFinite(animationMixer.timeScale) ? animationMixer.timeScale : 1;
    }
    modelRoot.updateMatrixWorld(true);

    const morphMeshes = [];
    const skinnedMeshes = [];
    let maxAttachedMorphs = 0;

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
        const keys = Object.keys(d);
        maxAttachedMorphs = Math.max(maxAttachedMorphs, keys.length);

        const lockedZeroIndices = [];
        for (let k = 0; k < keys.length; k++) {
          const name = keys[k];
          if (LOCKED_MOUTH_KEY_RE.test(name)) {
            const idxVal = d[name];
            lockedZeroIndices.push({ name, idx: idxVal });
            obj.morphTargetInfluences[idxVal] = 0;
          }
        }

        morphMeshes.push({
          mesh: obj,
          inf: obj.morphTargetInfluences,
          lockedZeroIndices,
          idx: {
            eyeBlinkLeft: d.eyeBlinkLeft,
            eyeBlinkRight: d.eyeBlinkRight,
            mouthSmileLeft: d.mouthSmileLeft,
            mouthSmileRight: d.mouthSmileRight,
            eyeLookLeft: d.eyeLookLeft,
            eyeLookRight: d.eyeLookRight,
            eyeLookUp: d.eyeLookUp,
            eyeLookDown: d.eyeLookDown
          }
        });
      }
    });

    this.skinnedMeshes = skinnedMeshes;
    this.morphMeshes = morphMeshes;
    this.morphCount = maxAttachedMorphs;

    // Bind core skeleton + eye channels from normalized boneMap
    this.coreBones = {
      hips: this._getBone(['Hips']),
      waistFlex: this._getBone(['Waist_Flex']),
      spine: this._getBone(['Spine']),
      spine1: this._getBone(['Spine1']),
      spine2: this._getBone(['Spine2', 'Chest']),
      chestBreath: this._getBone(['Chest_Breath']),
      neck: this._getBone(['Neck']),
      neckUpper: this._getBone(['Neck_Upper']),
      head: this._getBone(['Head']),
      eyeL: this._getBone(['Face_Eye_L']),
      eyeR: this._getBone(['Face_Eye_R']),
      leftUpperArm: this._getBone(['LeftArm', 'LeftUpperArm']),
      leftLowerArm: this._getBone(['LeftForeArm', 'LeftLowerArm']),
      leftHand: this._getBone(['LeftHand']),
      rightUpperArm: this._getBone(['RightArm', 'RightUpperArm']),
      rightLowerArm: this._getBone(['RightForeArm', 'RightLowerArm']),
      rightHand: this._getBone(['RightHand'])
    };

    const coreChannelChecks = [
      Boolean(this.coreBones.spine || this.coreBones.waistFlex),
      Boolean(this.coreBones.spine1 || this.coreBones.spine2),
      Boolean(this.coreBones.neck || this.coreBones.neckUpper),
      Boolean(this.coreBones.head),
      Boolean(this.coreBones.leftUpperArm),
      Boolean(this.coreBones.leftLowerArm),
      Boolean(this.coreBones.leftHand),
      Boolean(this.coreBones.rightUpperArm),
      Boolean(this.coreBones.rightLowerArm),
      Boolean(this.coreBones.rightHand)
    ];

    let boundCount = 0;
    for (let i = 0; i < coreChannelChecks.length; i++) {
      if (coreChannelChecks[i]) boundCount++;
    }

    this.fingerEntries = [];
    for (let i = 0; i < FINGER_BONE_MAP.length; i++) {
      const [binIdx, candidates, isRight, isThumb] = FINGER_BONE_MAP[i];
      const entry = this._getBone(candidates);
      if (entry) {
        this.fingerEntries.push({ binIdx, entry, isRight, isThumb });
        boundCount++;
      }
    }
    this.boundBoneCount = boundCount;

    // Freeze ~380+ unused physics/corrective/facial bones (keep active skeleton & ancestors mutable)
    const activeBoneSet = new Set();
    const markChainActive = (bone) => {
      let cur = bone;
      while (cur) {
        activeBoneSet.add(cur);
        if (cur === modelRoot) break;
        cur = cur.parent;
      }
    };
    const coreValues = Object.values(this.coreBones);
    for (let i = 0; i < coreValues.length; i++) {
      if (coreValues[i]?.bone) markChainActive(coreValues[i].bone);
    }
    for (let i = 0; i < this.fingerEntries.length; i++) {
      if (this.fingerEntries[i]?.entry?.bone) markChainActive(this.fingerEntries[i].entry.bone);
    }

    let activeCount = 0;
    let frozenCount = 0;
    for (let i = 0; i < this.allBoneEntries.length; i++) {
      const entry = this.allBoneEntries[i];
      if (activeBoneSet.has(entry.bone)) {
        entry.bone.matrixAutoUpdate = true;
        activeCount++;
      } else {
        entry.bone.updateMatrix();
        entry.bone.matrixAutoUpdate = false;
        frozenCount++;
      }
    }
    modelRoot.updateMatrixWorld(true);
    this.activeBoneCount = activeCount;
    this.frozenBoneCount = frozenCount;

    console.log(
      `[LobbyEmotePlayer] ${this.boundBoneCount}/${this.boneCount || 40} bones bound | active=${activeCount}, frozen=${frozenCount}, morphs=${this.morphCount}`
    );

    this.attached = true;
    this._syncMixerPauseState();
  }

  detach() {
    for (let i = 0; i < this.allBoneEntries.length; i++) {
      this.allBoneEntries[i].bone.matrixAutoUpdate = true;
    }
    this._resetRigToRest();
    if (this.animationMixer) {
      this.animationMixer.timeScale = this._savedMixerScale;
      this.animationMixer = null;
    }
    this.modelRoot = null;
    this.boneMap.clear();
    this.allBoneEntries = [];
    this.coreBones = {};
    this.boundBoneCount = 0;
    this.activeBoneCount = 0;
    this.frozenBoneCount = 0;
    this.skinnedMeshes = [];
    this.morphMeshes = [];
    this.morphCount = 0;
    this.fingerEntries = [];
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

  playEmote({ fadeInSec = 1.8 } = {}) {
    if (!this.loaded) return;
    AudioDirector.stopBgm();
    this.mode = 'EMOTE';
    this.stoppingFade = false;
    this.fadeInSec = Math.max(0.1, Number(fadeInSec) || 1.8);
    this.fadeOutTailSec = 2.0;
    this.currentTimeSec = 0;
    this.currentFrame = 0;
    this.lastFallbackNowMs = performance.now();
    this.audioSynced = false;
    this._syncMixerPauseState();

    if (this.audioEl) {
      this.audioEl.muted = AudioDirector.isMuted();
      this.audioEl.volume = 0;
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
              this.audioSynced = Boolean(this.audioEl && !this.audioEl.paused && !this.audioEl.muted);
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

  playIntroEmote(opts) {
    return this.playEmote(opts);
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
      const targetTime = clamp(this.currentTimeSec, 0, Math.max(0, this.durationSec - 0.05));
      if (Math.abs((this.audioEl.currentTime || 0) - targetTime) > 0.06) {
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

  stopEmote({ fadeOutSec = 0.35 } = {}) {
    const wasEmote = this.mode === 'EMOTE';
    this.mode = 'IDLE';
    this.audioSynced = false;
    this.pendingAudioSync = false;
    this._syncMixerPauseState();

    if (this.audioEl && !this.audioEl.paused && fadeOutSec > 0.02) {
      this.stoppingFade = true;
      this.stopFadeTimer = 0;
      this.stopFadeDuration = fadeOutSec;
      this.stopFadeStartVol = this.audioEl.volume || 0;
    } else if (this.audioEl) {
      this.stoppingFade = false;
      try {
        this.audioEl.volume = 0;
        this.audioEl.pause();
      } catch (_) {}
    }

    if (wasEmote) {
      this._emitStateChange();
    }
  }

  enterIdleMode(opts = { fadeOutSec: 0 }) {
    return this.stopEmote(opts);
  }

  handleTap() {
    if (this.mode === 'IDLE') {
      this.playEmote({ fadeInSec: 1.0 });
      return this.mode;
    }
    if (this.mode === 'EMOTE' && this.pendingAudioSync && !AudioDirector.isMuted()) {
      this.syncAudioOnUserGesture();
      return this.mode;
    }
    this.stopEmote({ fadeOutSec: 0.35 });
    return this.mode;
  }

  toggleEmoteIdle() {
    if (this.mode === 'EMOTE') {
      this.stopEmote({ fadeOutSec: 0.35 });
    } else {
      this.playEmote({ fadeInSec: 1.0 });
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

  _applyDeltaQuat(entry, deltaQuat, slerpT) {
    if (!entry) return;
    _qTargetLocal.multiplyQuaternions(entry.restQuat, deltaQuat).normalize();
    entry.bone.quaternion.slerp(_qTargetLocal, slerpT);
  }

  _updateAudioEnvelope(dt, remainingSec) {
    if (!this.audioEl) return;

    if (this.stoppingFade) {
      this.stopFadeTimer += dt;
      const ratio = clamp(1 - this.stopFadeTimer / Math.max(0.01, this.stopFadeDuration), 0, 1);
      this.audioEl.volume = clamp(this.stopFadeStartVol * ratio, 0, 1);
      if (ratio <= 0.005) {
        this.stoppingFade = false;
        this.audioEl.volume = 0;
        try {
          this.audioEl.pause();
        } catch (_) {}
      }
      return;
    }

    if (this.mode !== 'EMOTE') return;

    const targetVol = AudioDirector.isMuted() ? 0 : getConfiguredEmoteVolume();
    const fadeInFactor = clamp(this.currentTimeSec / Math.max(0.05, this.fadeInSec), 0, 1);
    const fadeOutFactor =
      remainingSec <= this.fadeOutTailSec
        ? clamp(remainingSec / Math.max(0.05, this.fadeOutTailSec), 0, 1)
        : 1.0;

    this.audioEl.volume = clamp(targetVol * fadeInFactor * fadeOutFactor, 0, 1);
  }

  update(dt, dragVelY = 0) {
    if (!this.attached) return;
    const nowMs = performance.now();
    const clampedDt = clamp(dt || 0.016, 0.001, 0.05);
    const slerpT = clamp(1 - Math.exp(-15 * clampedDt), 0.16, 0.36);
    this.elapsedIdle += clampedDt;

    // Auto-recenter mobile tap gaze after 4.0s idle
    if (this.isTouchGaze && nowMs - this.lastTouchGazeMs > 4000) {
      this.targetGazeX = 0;
      this.targetGazeY = 0;
      this.isTouchGaze = false;
    }

    const gazeLerp = clamp(1 - Math.pow(1 - 0.08, clampedDt * 60), 0.04, 0.28);
    this.smoothGazeX = THREE.MathUtils.lerp(this.smoothGazeX, this.targetGazeX, gazeLerp);
    this.smoothGazeY = THREE.MathUtils.lerp(this.smoothGazeY, this.targetGazeY, gazeLerp);

    // Advance emote timeline locked to OGG when playing, or resilient fallback clock
    let tailCrossfadeRatio = 1.0;
    if (this.mode === 'EMOTE' && this.loaded && this.frameCount > 1) {
      if (this.audioEl && !this.audioEl.paused && !this.audioEl.muted && Number.isFinite(this.audioEl.currentTime)) {
        this.currentTimeSec = this.audioEl.currentTime;
        this.audioSynced = true;
        this.pendingAudioSync = false;
        this.lastFallbackNowMs = nowMs;
      } else {
        this.audioSynced = false;
        const wallStep = clamp((nowMs - (this.lastFallbackNowMs || nowMs)) / 1000, 0.001, 0.15);
        this.lastFallbackNowMs = nowMs;
        this.currentTimeSec += wallStep;
      }

      const remainingSec = Math.max(0, this.durationSec - this.currentTimeSec);
      this._updateAudioEnvelope(clampedDt, remainingSec);

      if (remainingSec <= this.fadeOutTailSec) {
        tailCrossfadeRatio = clamp(remainingSec / Math.max(0.05, this.fadeOutTailSec), 0, 1);
      }

      if (remainingSec <= 0.02 || this.currentTimeSec >= this.durationSec) {
        this.currentTimeSec = this.durationSec;
        this.stopEmote({ fadeOutSec: 0 });
      }
    } else {
      this._updateAudioEnvelope(clampedDt, 0);
    }

    const targetWeight = this.mode === 'EMOTE' ? tailCrossfadeRatio : 0.0;
    this.emoteWeight = THREE.MathUtils.lerp(this.emoteWeight, targetWeight, 1 - Math.exp(-7.5 * clampedDt));

    const ew = this.emoteWeight;
    const iw = 1.0 - ew;

    const frameFloat = this.loaded ? clamp(this.currentTimeSec * this.fps, 0, Math.max(0, this.frameCount - 1)) : 0;
    const f0 = Math.floor(frameFloat);
    const f1 = Math.min(Math.max(0, this.frameCount - 1), f0 + 1);
    const alpha = frameFloat - f0;
    this.currentFrame = f0;

    // 1. Hips sway
    const hipsEntry = this.coreBones.hips;
    if (hipsEntry) {
      let dx = 0;
      let dy = 0;
      let dz = 0;
      if (this.loaded && ew > 0.005) {
        const s0 = f0 * 3;
        const s1 = f1 * 3;
        dx = THREE.MathUtils.lerp(this.sways[s0], this.sways[s1], alpha) * ew;
        dy = THREE.MathUtils.lerp(this.sways[s0 + 1], this.sways[s1 + 1], alpha) * ew;
        dz = THREE.MathUtils.lerp(this.sways[s0 + 2], this.sways[s1 + 2], alpha) * ew;
      }
      dx += Math.sin(this.elapsedIdle * 1.15) * 0.007 * iw;
      dy += Math.sin(this.elapsedIdle * 2.15) * 0.003 * iw;

      hipsEntry.bone.position.set(hipsEntry.restPos.x + dx, hipsEntry.restPos.y + dy, hipsEntry.restPos.z + dz);

      _eTmp.set(0, clamp(dx * 1.6 + this.smoothGazeX * 0.03 * iw, -0.10, 0.10), clamp(-dx * 0.9, -0.06, 0.06), 'XYZ');
      _qDelta.setFromEuler(_eTmp);
      this._applyDeltaQuat(hipsEntry, _qDelta, slerpT);
    }

    // 2. Spine (Waist_Flex 35% + Spine 65%), Chest (Spine1 40% + Spine2 60%) & Chest_Breath
    const idleSwayZ = Math.sin(this.elapsedIdle * 1.15) * 0.02 * iw;
    const breathWave = Math.sin(this.elapsedIdle * 2.15);
    const breathAngle = breathWave * (0.014 * ew + 0.028 * iw);

    if (this.loaded && ew > 0.005) {
      this._sampleBoneQuat(f0, f1, alpha, 0, _qC);
      _qSplit.copy(_qIdentity).slerp(_qC, 0.35 * ew);
      _qExtra.setFromEuler(_eExtra.set(0, 0, idleSwayZ * 0.4, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.waistFlex, _qDelta.multiplyQuaternions(_qSplit, _qExtra), slerpT);

      _qSplit.copy(_qIdentity).slerp(_qC, 0.65 * ew);
      _qExtra.setFromEuler(_eExtra.set(0, 0, idleSwayZ * 0.6, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.spine, _qDelta.multiplyQuaternions(_qSplit, _qExtra), slerpT);

      this._sampleBoneQuat(f0, f1, alpha, 1, _qC);
      _qSplit.copy(_qIdentity).slerp(_qC, 0.40 * ew);
      _qExtra.setFromEuler(_eExtra.set(0, this.smoothGazeX * 0.02 * iw, -idleSwayZ * 0.25, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.spine1, _qDelta.multiplyQuaternions(_qSplit, _qExtra), slerpT);

      _qSplit.copy(_qIdentity).slerp(_qC, 0.60 * ew);
      _qExtra.setFromEuler(_eExtra.set(breathWave * 0.008 * iw, this.smoothGazeX * 0.03 * iw, -idleSwayZ * 0.35, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.spine2, _qDelta.multiplyQuaternions(_qSplit, _qExtra), slerpT);
    } else {
      this._applyDeltaQuat(this.coreBones.waistFlex, _qDelta.setFromEuler(_eExtra.set(0, 0, idleSwayZ * 0.4, 'XYZ')), slerpT);
      this._applyDeltaQuat(this.coreBones.spine, _qDelta.setFromEuler(_eExtra.set(0, 0, idleSwayZ * 0.6, 'XYZ')), slerpT);
      this._applyDeltaQuat(this.coreBones.spine1, _qDelta.setFromEuler(_eExtra.set(0, this.smoothGazeX * 0.02, -idleSwayZ * 0.25, 'XYZ')), slerpT);
      this._applyDeltaQuat(this.coreBones.spine2, _qDelta.setFromEuler(_eExtra.set(breathWave * 0.008, this.smoothGazeX * 0.03, -idleSwayZ * 0.35, 'XYZ')), slerpT);
    }

    this._applyDeltaQuat(this.coreBones.chestBreath, _qDelta.setFromEuler(_eTmp.set(breathAngle, 0, 0, 'XYZ')), slerpT);

    // 3. Neck (35% tracking) & Head (65% tracking) + gentle Idle downward nod (-0.11 rad on wX = (-1,0,0))
    const trackWeight = THREE.MathUtils.lerp(1.0, 0.25, ew);
    const totalYaw = this.smoothGazeX * 0.314 * trackWeight; // +/- 18 deg
    const totalPitch = this.smoothGazeY * 0.175 * trackWeight; // +/- 10 deg
    const idleHeadNod = -0.11 * iw;
    const nkPitch = totalPitch * 0.35;
    const nkYaw = totalYaw * 0.35;
    const hdPitch = totalPitch * 0.65 + idleHeadNod;
    const hdYaw = totalYaw * 0.65;
    const hdRoll = Math.sin(this.elapsedIdle * 0.9) * 0.022 * iw;

    if (this.loaded && ew > 0.005) {
      this._sampleBoneQuat(f0, f1, alpha, 2, _qC);
      _qSplit.copy(_qIdentity).slerp(_qC, 0.5 * ew);
      _qExtra.setFromEuler(_eExtra.set(nkPitch * 0.5, nkYaw * 0.5, 0, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.neck, _qDelta.multiplyQuaternions(_qSplit, _qExtra), slerpT);
      this._applyDeltaQuat(this.coreBones.neckUpper, _qDelta, slerpT);

      this._sampleBoneQuat(f0, f1, alpha, 3, _qC);
      _qSplit.copy(_qIdentity).slerp(_qC, ew);
      _qExtra.setFromEuler(_eExtra.set(hdPitch, hdYaw, hdRoll, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.head, _qDelta.multiplyQuaternions(_qSplit, _qExtra), slerpT);
    } else {
      _qExtra.setFromEuler(_eExtra.set(nkPitch * 0.5, nkYaw * 0.5, 0, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.neck, _qExtra, slerpT);
      this._applyDeltaQuat(this.coreBones.neckUpper, _qExtra, slerpT);
      this._applyDeltaQuat(this.coreBones.head, _qDelta.setFromEuler(_eExtra.set(hdPitch, hdYaw, hdRoll, 'XYZ')), slerpT);
    }

    // Direct 3D Eye bone gaze (+rx pitch up, +rz look right in verified Face_Eye_L/R space)
    if (this.coreBones.eyeL || this.coreBones.eyeR) {
      const eyePitch = this.smoothGazeY * 0.14 * trackWeight;
      const eyeYaw = this.smoothGazeX * 0.22 * trackWeight;
      _qDelta.setFromEuler(_eTmp.set(eyePitch, 0, eyeYaw, 'XYZ'));
      this._applyDeltaQuat(this.coreBones.eyeL, _qDelta, gazeLerp);
      this._applyDeltaQuat(this.coreBones.eyeR, _qDelta, gazeLerp);
    }

    // 4. Arms, Forearms & Wrists (relaxed natural straight Idle vs live v2_clean Emote)
    this._updateArmChain(false, 4, 5, 6, f0, f1, alpha, ew, iw, slerpT);
    this._updateArmChain(true, 7, 8, 9, f0, f1, alpha, ew, iw, slerpT);

    // 5. 30 Finger Bones
    this._updateFingers(f0, f1, alpha, ew, slerpT);

    // 6. Morph Targets (strictly 8 kept channels: blink, smile, eyeLook*)
    this._updateMorphs(f0, f1, alpha, ew, clampedDt, trackWeight);

    // 7. Synchronize SkinnedMesh skeletons (physics bones frozen in Lobby)
    for (let i = 0; i < this.skinnedMeshes.length; i++) {
      this.skinnedMeshes[i].skeleton?.update?.();
    }
  }

  _updateArmChain(isRight, binUpper, binLower, binHand, f0, f1, alpha, ew, iw, slerpT) {
    const sign = isRight ? -1 : 1;
    const upperEntry = isRight ? this.coreBones.rightUpperArm : this.coreBones.leftUpperArm;
    const lowerEntry = isRight ? this.coreBones.rightLowerArm : this.coreBones.leftLowerArm;
    const handEntry = isRight ? this.coreBones.rightHand : this.coreBones.leftHand;

    // Natural relaxed Idle Pose: upper arms hang gently beside hips without elbow pinch or A-pose flare
    const iRx = -0.04;
    const iRy = 0;
    const iRz = sign * 0.22;

    let ax = iRx;
    let ay = iRy;
    let az = iRz;

    if (this.loaded && ew > 0.005) {
      this._sampleBoneQuat(f0, f1, alpha, binUpper, _qA);
      _eTmp.setFromQuaternion(_qA, 'XYZ');
      const eRx = _eTmp.x - 0.21;
      const eRy = _eTmp.y * 0.55;
      const eRz = -_eTmp.z * 0.85 + sign * 0.052;

      ax = THREE.MathUtils.lerp(iRx, eRx, ew);
      ay = THREE.MathUtils.lerp(iRy, eRy, ew);
      az = THREE.MathUtils.lerp(iRz, eRz, ew);
    }

    if (upperEntry) {
      _qDelta.setFromEuler(_eTmp.set(ax, ay, az, 'XYZ'));
      this._applyDeltaQuat(upperEntry, _qDelta, slerpT);
    }

    // Soft straight Idle forearm (zero pronation twist & subtle Z alignment to clear rest-pose flare)
    const idleBend = 0.10;
    let bend = idleBend;
    if (this.loaded && ew > 0.005) {
      this._sampleBoneQuat(f0, f1, alpha, binLower, _qA);
      _eTmp.setFromQuaternion(_qA, 'XYZ');
      const emoteBend = clamp(Math.abs(_eTmp.y), 0, 1.58);
      bend = THREE.MathUtils.lerp(idleBend, emoteBend, ew);
    }

    if (lowerEntry) {
      const pronation = sign * bend * 0.12 * ew;
      const foreZ = sign * 0.14 * iw;
      _qDelta.setFromEuler(_eTmp.set(-bend, pronation, foreZ, 'XYZ'));
      this._applyDeltaQuat(lowerEntry, _qDelta, slerpT);
    }

    const iWx = 0.02;
    const iWy = 0;
    const iWz = sign * -0.03;
    let wx = iWx;
    let wy = iWy;
    let wz = iWz;
    if (this.loaded && ew > 0.005) {
      this._sampleBoneQuat(f0, f1, alpha, binHand, _qA);
      _eTmp.setFromQuaternion(_qA, 'XYZ');
      wx = THREE.MathUtils.lerp(iWx, clamp(_eTmp.x, -0.45, 0.45), ew);
      wy = THREE.MathUtils.lerp(iWy, clamp(_eTmp.y * 0.8, -0.40, 0.40), ew);
      wz = THREE.MathUtils.lerp(iWz, clamp(-_eTmp.z * 0.85, -0.45, 0.45), ew);
    }

    if (handEntry) {
      _qDelta.setFromEuler(_eTmp.set(wx, wy, wz, 'XYZ'));
      this._applyDeltaQuat(handEntry, _qDelta, slerpT);
    }
  }

  _updateFingers(f0, f1, alpha, ew, slerpT) {
    if (!this.fingerEntries.length) return;
    for (let i = 0; i < this.fingerEntries.length; i++) {
      const { binIdx, entry, isThumb } = this.fingerEntries[i];
      const idleCurl = isThumb ? 0.12 : 0.16;
      let curl = idleCurl;
      if (this.loaded && ew > 0.005) {
        this._sampleBoneQuat(f0, f1, alpha, binIdx, _qA);
        _eTmp.setFromQuaternion(_qA, 'XYZ');
        const emoteCurl = clamp(Math.abs(_eTmp.x) * (isThumb ? 0.55 : 1.0), 0, 1.05);
        curl = THREE.MathUtils.lerp(idleCurl, emoteCurl, ew);
      }
      _qDelta.setFromEuler(_eTmp.set(-curl, 0, 0, 'XYZ'));
      this._applyDeltaQuat(entry, _qDelta, slerpT);
    }
  }

  _updateMorphs(f0, f1, alpha, ew, dt, trackWeight) {
    if (!this.morphMeshes.length) return;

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
    let bSmileL = 0.25;
    let bSmileR = 0.25;

    if (this.loaded && ew > 0.005) {
      const i0 = f0 * this.blendCount;
      const i1 = f1 * this.blendCount;
      for (let k = 0; k < 5 && k < this.blendCount; k++) {
        this.currentBlends[k] = THREE.MathUtils.lerp(this.blends[i0 + k], this.blends[i1 + k], alpha);
      }
      bBlinkL = THREE.MathUtils.lerp(idleBlink, clamp(this.currentBlends[0], 0, 1), ew);
      bBlinkR = THREE.MathUtils.lerp(idleBlink, clamp(this.currentBlends[1], 0, 1), ew);
      bSmileL = THREE.MathUtils.lerp(0.25, clamp(this.currentBlends[3], 0, 1), ew);
      bSmileR = THREE.MathUtils.lerp(0.25, clamp(this.currentBlends[4], 0, 1), ew);
    }

    const lookRight = clamp(this.smoothGazeX, 0, 1) * 0.42 * trackWeight;
    const lookLeft = clamp(-this.smoothGazeX, 0, 1) * 0.42 * trackWeight;
    const lookUp = clamp(this.smoothGazeY, 0, 1) * 0.42 * trackWeight;
    const lookDown = clamp(-this.smoothGazeY, 0, 1) * 0.42 * trackWeight;

    const lerpRate = 1 - Math.exp(-16 * dt);
    for (let i = 0; i < this.morphMeshes.length; i++) {
      const { inf, idx, lockedZeroIndices } = this.morphMeshes[i];

      if (idx.eyeBlinkLeft !== undefined) inf[idx.eyeBlinkLeft] = THREE.MathUtils.lerp(inf[idx.eyeBlinkLeft] || 0, bBlinkL, lerpRate);
      if (idx.eyeBlinkRight !== undefined) inf[idx.eyeBlinkRight] = THREE.MathUtils.lerp(inf[idx.eyeBlinkRight] || 0, bBlinkR, lerpRate);
      if (idx.mouthSmileLeft !== undefined) inf[idx.mouthSmileLeft] = THREE.MathUtils.lerp(inf[idx.mouthSmileLeft] || 0, bSmileL, lerpRate);
      if (idx.mouthSmileRight !== undefined) inf[idx.mouthSmileRight] = THREE.MathUtils.lerp(inf[idx.mouthSmileRight] || 0, bSmileR, lerpRate);

      if (idx.eyeLookLeft !== undefined) inf[idx.eyeLookLeft] = THREE.MathUtils.lerp(inf[idx.eyeLookLeft] || 0, lookLeft, lerpRate);
      if (idx.eyeLookRight !== undefined) inf[idx.eyeLookRight] = THREE.MathUtils.lerp(inf[idx.eyeLookRight] || 0, lookRight, lerpRate);
      if (idx.eyeLookUp !== undefined) inf[idx.eyeLookUp] = THREE.MathUtils.lerp(inf[idx.eyeLookUp] || 0, lookUp, lerpRate);
      if (idx.eyeLookDown !== undefined) inf[idx.eyeLookDown] = THREE.MathUtils.lerp(inf[idx.eyeLookDown] || 0, lookDown, lerpRate);

      for (let z = 0; z < lockedZeroIndices.length; z++) {
        inf[lockedZeroIndices[z].idx] = 0;
      }
    }
  }

  getMorphDebug() {
    if (!this.morphMeshes.length) return null;
    const { inf, idx, lockedZeroIndices } = this.morphMeshes[0];
    let visemeMax = 0;
    let lockedZeroMax = 0;
    let jawVal = 0;
    for (let z = 0; z < lockedZeroIndices.length; z++) {
      const { name, idx: mIdx } = lockedZeroIndices[z];
      const v = Math.abs(inf[mIdx] || 0);
      if (v > lockedZeroMax) lockedZeroMax = v;
      if (/^viseme_/i.test(name) && v > visemeMax) visemeMax = v;
      if (name === 'jawOpen') jawVal = inf[mIdx] || 0;
    }
    return {
      jawOpen: jawVal,
      visemeMax,
      lockedZeroMax,
      mouthSmileLeft: idx.mouthSmileLeft !== undefined ? Number((inf[idx.mouthSmileLeft] || 0).toFixed(3)) : 0,
      mouthSmileRight: idx.mouthSmileRight !== undefined ? Number((inf[idx.mouthSmileRight] || 0).toFixed(3)) : 0,
      eyeLookLeft: idx.eyeLookLeft !== undefined ? Number((inf[idx.eyeLookLeft] || 0).toFixed(3)) : 0,
      eyeLookRight: idx.eyeLookRight !== undefined ? Number((inf[idx.eyeLookRight] || 0).toFixed(3)) : 0,
      eyeLookUp: idx.eyeLookUp !== undefined ? Number((inf[idx.eyeLookUp] || 0).toFixed(3)) : 0,
      eyeLookDown: idx.eyeLookDown !== undefined ? Number((inf[idx.eyeLookDown] || 0).toFixed(3)) : 0
    };
  }

  getState() {
    const dbg = this.getMorphDebug();
    return {
      loaded: this.loaded,
      attached: this.attached,
      mode: this.mode,
      emoteWeight: Number(this.emoteWeight.toFixed(3)),
      frame: this.currentFrame,
      frameCount: this.frameCount,
      fps: this.fps,
      durationSec: Number(this.durationSec.toFixed(2)),
      audioTime: Number(this.currentTimeSec.toFixed(3)),
      audioSynced: this.audioSynced,
      pendingAudioSync: this.pendingAudioSync,
      audioVolume: this.audioEl ? Number(this.audioEl.volume.toFixed(3)) : 0,
      morphCount: this.morphCount,
      prunedMorphCount: this.prunedMorphCount,
      physBoneCount: 0,
      activeBones: this.activeBoneCount,
      frozenBones: this.frozenBoneCount,
      boundBones: this.boundBoneCount,
      jawOpen: dbg ? dbg.jawOpen : 0,
      visemeMax: dbg ? dbg.visemeMax : 0,
      lockedZeroMax: dbg ? dbg.lockedZeroMax : 0,
      smileLeft: dbg ? dbg.mouthSmileLeft : 0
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
