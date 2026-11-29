/**
 * RAPSONYX 100ms JSON Emote Player V3 (SLERP-Ready Local glTF Quaternions)
 * - Loads emote_video_01_100ms_v3_data.json once via AssetRegistry
 * - Binary search over `times` array + shortest-path THREE.Quaternion.slerpQuaternions
 * - Applies local [x, y, z, w] quaternions directly to bound bones (never multiplied by restQuat/worldMatrix)
 * - Enforces Solid GLB rules every frame: mouthOpen === 0.0, mouthSmile <= 0.42, Jaw locked
 * - Smoothly crossfades via blendWeight from current Idle bone pose
 */

import * as THREE from 'three';
import { AssetRegistry } from '../core/AssetRegistry.js';

const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qRes = new THREE.Quaternion();

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

export class EmotePlayerV3 {
  constructor() {
    this.loaded = false;
    this._loadPromise = null;

    this.version = '';
    this.emoteName = '';
    this.stepMs = 100;
    this.durationSec = 0;
    this.totalFrames = 0;
    this.times = new Float32Array(0);
    this.boneNames = [];
    this.morphNames = [];
    this.frames = [];

    this.boundBones = [];
    this.boundBoneCount = 0;
    this.morphMappings = [];
    this.lastFrameIdx = 0;
    this._segOut = { i0: 0, i1: 0, alpha: 0 };
  }

  async load(jsonAlias = 'lobby_emote_v3_json') {
    if (this.loaded) return true;
    if (this._loadPromise) return this._loadPromise;

    this._loadPromise = (async () => {
      const data = await AssetRegistry.fetchAssetJson(jsonAlias, {
        saveToCache: true,
        pinned: true,
        packId: 'starter_pack'
      });

      if (!data || !Array.isArray(data.frames) || !Array.isArray(data.times) || data.frames.length === 0) {
        throw new Error('Invalid V3 emote JSON payload');
      }

      this.version = String(data.version || 'v4_emote_player_clean_1.0');
      this.emoteName = String(data.emote_name || 'emote_video_01_100ms');
      this.stepMs = Number(data.step_ms || 100);
      this.totalFrames = data.frames.length;
      this.times = Float32Array.from(data.times);
      const lastTime = this.times[this.times.length - 1] || 0;
      this.durationSec = Math.max(Number(data.duration_sec || 0), lastTime);
      this.boneNames = Array.isArray(data.bone_names) ? data.bone_names : [];
      this.morphNames = Array.isArray(data.morph_names) ? data.morph_names : [];
      this.frames = data.frames;
      this.loaded = true;
      return true;
    })().catch((err) => {
      this._loadPromise = null;
      throw err;
    });

    return this._loadPromise;
  }

  attach(getBoneFn, morphMeshes) {
    this.boundBones = [];
    this.boundBoneCount = 0;
    this.morphMappings = [];
    if (typeof getBoneFn !== 'function') return;

    const bound = [];
    let count = 0;
    for (let i = 0; i < this.boneNames.length; i++) {
      const name = this.boneNames[i];
      if (/^jaw$/i.test(name)) {
        bound.push(null);
        continue;
      }
      const entry = getBoneFn([name]);
      if (entry?.bone) {
        bound.push(entry.bone);
        count++;
      } else {
        bound.push(null);
      }
    }
    this.boundBones = bound;
    this.boundBoneCount = count;

    const meshes = morphMeshes || [];
    for (let m = 0; m < meshes.length; m++) {
      const { inf, dict } = meshes[m];
      if (!inf || !dict) continue;
      const slots = [];
      for (let k = 0; k < this.morphNames.length; k++) {
        const mName = this.morphNames[k];
        const targetIdx = dict[mName];
        if (targetIdx !== undefined) {
          slots.push({
            srcIdx: k,
            targetIdx,
            isMouthOpen: mName === 'mouthOpen',
            isMouthSmile: mName === 'mouthSmile'
          });
        }
      }
      this.morphMappings.push({ inf, slots });
    }
  }

  detach() {
    this.boundBones = [];
    this.boundBoneCount = 0;
    this.morphMappings = [];
  }

  _findFrameSegment(timeSec, out) {
    const times = this.times;
    const n = this.totalFrames;
    if (n <= 1) {
      out.i0 = 0;
      out.i1 = 0;
      out.alpha = 0;
      return out;
    }
    if (timeSec <= times[0]) {
      out.i0 = 0;
      out.i1 = 0;
      out.alpha = 0;
      return out;
    }
    const last = n - 1;
    if (timeSec >= times[last]) {
      out.i0 = last;
      out.i1 = last;
      out.alpha = 0;
      return out;
    }

    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (times[mid] <= timeSec) lo = mid;
      else hi = mid;
    }

    const span = times[hi] - times[lo];
    out.i0 = lo;
    out.i1 = hi;
    out.alpha = span > 1e-6 ? clamp((timeSec - times[lo]) / span, 0, 1) : 0;
    return out;
  }

  applyFrame(timeSec, blendWeight = 1.0) {
    if (!this.loaded || this.totalFrames === 0 || blendWeight <= 0.0005) return;

    const seg = this._findFrameSegment(timeSec, this._segOut);
    this.lastFrameIdx = seg.i0;
    const f0 = this.frames[seg.i0];
    const f1 = this.frames[seg.i1];
    const alpha = seg.alpha;
    const b0 = f0?.b;
    const b1 = f1?.b;
    const bw = clamp(blendWeight, 0, 1);

    if (b0 && b1) {
      for (let i = 0; i < this.boundBones.length; i++) {
        const bone = this.boundBones[i];
        if (!bone) continue;
        const qa = b0[i];
        const qb = b1[i];
        if (!qa || !qb) continue;

        _qA.set(qa[0], qa[1], qa[2], qa[3]);
        _qB.set(qb[0], qb[1], qb[2], qb[3]);
        if (_qA.dot(_qB) < 0) {
          _qB.set(-_qB.x, -_qB.y, -_qB.z, -_qB.w);
        }
        _qRes.slerpQuaternions(_qA, _qB, alpha).normalize();

        if (bw >= 0.999) {
          bone.quaternion.copy(_qRes);
        } else {
          bone.quaternion.slerp(_qRes, bw).normalize();
        }
      }
    }

    const m0 = f0?.m;
    const m1 = f1?.m;
    if (m0 && m1) {
      for (let m = 0; m < this.morphMappings.length; m++) {
        const { inf, slots } = this.morphMappings[m];
        for (let s = 0; s < slots.length; s++) {
          const slot = slots[s];
          if (slot.isMouthOpen) {
            inf[slot.targetIdx] = 0.0;
            continue;
          }
          const v0 = m0[slot.srcIdx] || 0;
          const v1 = m1[slot.srcIdx] || 0;
          let targetVal = THREE.MathUtils.lerp(v0, v1, alpha);
          if (slot.isMouthSmile) {
            targetVal = clamp(targetVal, 0, 0.42);
          } else {
            targetVal = clamp(targetVal, 0, 1);
          }
          inf[slot.targetIdx] = bw >= 0.999 ? targetVal : THREE.MathUtils.lerp(inf[slot.targetIdx] || 0, targetVal, bw);
        }
      }
    }
  }
}
