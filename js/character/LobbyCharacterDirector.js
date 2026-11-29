/**
 * RAPSONYX V4.3 Half-Body Lobby Character Director
 * - Calm charming bone-coordinate idol pose (ZERO mouse/cursor tracking or parallax)
 * - Automatic random cute/funny procedural animations every 8 seconds:
 *   run_left_right, wave_hello, curious_peek, happy_hop_cheer, shy_sway
 * - Smooth 0.35s ease-in / 0.40s ease-out blending & 60 FPS zero-allocation math
 * - Hard Solid GLB lock every frame: mouthOpen === 0.0, mouthSmile <= 0.42, Jaw locked
 */

import * as THREE from 'three';

export const RANDOM_ANIM_NAMES = Object.freeze([
  'run_left_right',
  'wave_hello',
  'curious_peek',
  'happy_hop_cheer',
  'shy_sway'
]);

const ANIM_DURATIONS = Object.freeze({
  run_left_right: 4.4,
  wave_hello: 3.6,
  curious_peek: 3.8,
  happy_hop_cheer: 3.6,
  shy_sway: 4.0
});

const FINGER_SPECS = Object.freeze([
  ['LeftHandThumb2', false, true],
  ['LeftHandIndex1', false, false],
  ['LeftHandIndex2', false, false],
  ['LeftHandIndex3', false, false],
  ['LeftHandMiddle1', false, false],
  ['LeftHandMiddle2', false, false],
  ['LeftHandMiddle3', false, false],
  ['LeftHandRing1', false, false],
  ['LeftHandRing2', false, false],
  ['LeftHandRing3', false, false],
  ['LeftHandPinky1', false, false],
  ['LeftHandPinky2', false, false],
  ['LeftHandPinky3', false, false],
  ['RightHandThumb2', true, true],
  ['RightHandIndex1', true, false],
  ['RightHandIndex2', true, false],
  ['RightHandIndex3', true, false],
  ['RightHandMiddle1', true, false],
  ['RightHandMiddle2', true, false],
  ['RightHandMiddle3', true, false],
  ['RightHandRing1', true, false],
  ['RightHandRing2', true, false],
  ['RightHandRing3', true, false],
  ['RightHandPinky1', true, false],
  ['RightHandPinky2', true, false],
  ['RightHandPinky3', true, false]
]);

function normalizeBoneName(name) {
  return String(name || '').toLowerCase().replace(/^mixamorig:?/, '').replace(/[^a-z0-9]/g, '');
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-5, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function createPoseBuffer() {
  return {
    rootX: 0,
    rootY: 0,
    rootYaw: 0,
    hipPosX: 0,
    hipPosY: 0,
    hipsE: [0, 0, 0],
    spineE: [0, 0, 0],
    spine1E: [0, 0, 0],
    spine2E: [0, 0, 0],
    shLiftL: 0,
    shLiftR: 0,
    neckE: [0, 0, 0],
    headE: [0, 0, 0],
    eyeE: [0, 0, 0],
    leftArm: [0.28, -0.88, 0.22],
    leftForeArm: [-0.46, -0.62, 0.38],
    leftHand: [-0.52, -0.42, 0.32],
    rightArm: [-0.30, -0.78, 0.48],
    rightForeArm: [0.64, 0.14, 0.56],
    rightHand: [0.38, 0.58, 0.52],
    fingerCurlL: 0.24,
    fingerCurlR: 0.16,
    hairAmpMul: 1.0,
    hairBiasX: 0.0,
    skirtAmpMul: 1.0,
    smile: 0.24,
    browUp: 0.0,
    browDown: 0.0,
    winkL: 0.0,
    winkR: 0.0,
    lookL: 0.0,
    lookR: 0.0,
    lookUp: 0.0,
    lookDown: 0.0
  };
}

function setVec3(arr, x, y, z) {
  arr[0] = x;
  arr[1] = y;
  arr[2] = z;
}

function lerpVec3(a, b, t, out) {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
}

function lerpNum(a, b, t) {
  return a + (b - a) * t;
}

function lerpPose(a, b, t, out) {
  out.rootX = lerpNum(a.rootX, b.rootX, t);
  out.rootY = lerpNum(a.rootY, b.rootY, t);
  out.rootYaw = lerpNum(a.rootYaw, b.rootYaw, t);
  out.hipPosX = lerpNum(a.hipPosX, b.hipPosX, t);
  out.hipPosY = lerpNum(a.hipPosY, b.hipPosY, t);

  lerpVec3(a.hipsE, b.hipsE, t, out.hipsE);
  lerpVec3(a.spineE, b.spineE, t, out.spineE);
  lerpVec3(a.spine1E, b.spine1E, t, out.spine1E);
  lerpVec3(a.spine2E, b.spine2E, t, out.spine2E);
  out.shLiftL = lerpNum(a.shLiftL, b.shLiftL, t);
  out.shLiftR = lerpNum(a.shLiftR, b.shLiftR, t);
  lerpVec3(a.neckE, b.neckE, t, out.neckE);
  lerpVec3(a.headE, b.headE, t, out.headE);
  lerpVec3(a.eyeE, b.eyeE, t, out.eyeE);

  lerpVec3(a.leftArm, b.leftArm, t, out.leftArm);
  lerpVec3(a.leftForeArm, b.leftForeArm, t, out.leftForeArm);
  lerpVec3(a.leftHand, b.leftHand, t, out.leftHand);
  lerpVec3(a.rightArm, b.rightArm, t, out.rightArm);
  lerpVec3(a.rightForeArm, b.rightForeArm, t, out.rightForeArm);
  lerpVec3(a.rightHand, b.rightHand, t, out.rightHand);

  out.fingerCurlL = lerpNum(a.fingerCurlL, b.fingerCurlL, t);
  out.fingerCurlR = lerpNum(a.fingerCurlR, b.fingerCurlR, t);
  out.hairAmpMul = lerpNum(a.hairAmpMul, b.hairAmpMul, t);
  out.hairBiasX = lerpNum(a.hairBiasX, b.hairBiasX, t);
  out.skirtAmpMul = lerpNum(a.skirtAmpMul, b.skirtAmpMul, t);

  out.smile = lerpNum(a.smile, b.smile, t);
  out.browUp = lerpNum(a.browUp, b.browUp, t);
  out.browDown = lerpNum(a.browDown, b.browDown, t);
  out.winkL = lerpNum(a.winkL, b.winkL, t);
  out.winkR = lerpNum(a.winkR, b.winkR, t);
  out.lookL = lerpNum(a.lookL, b.lookL, t);
  out.lookR = lerpNum(a.lookR, b.lookR, t);
  out.lookUp = lerpNum(a.lookUp, b.lookUp, t);
  out.lookDown = lerpNum(a.lookDown, b.lookDown, t);
}

// Reusable scratch math objects (zero GC allocations inside 60 FPS loop)
const _vUp = new THREE.Vector3(0, 1, 0);
const _vCurW = new THREE.Vector3();
const _vTargetW = new THREE.Vector3();
const _qRootW = new THREE.Quaternion();
const _qRootWInv = new THREE.Quaternion();
const _qParentW = new THREE.Quaternion();
const _qParentWInv = new THREE.Quaternion();
const _qWorldRest = new THREE.Quaternion();
const _qDeltaW = new THREE.Quaternion();
const _qDeltaLocalW = new THREE.Quaternion();
const _qTargetLocal = new THREE.Quaternion();
const _eTmp = new THREE.Euler(0, 0, 0, 'YXZ');
const _eFinger = new THREE.Euler(0, 0, 0, 'XYZ');

const _calmPose = createPoseBuffer();
const _animPose = createPoseBuffer();
const _finalPose = createPoseBuffer();

export class LobbyCharacterDirector {
  constructor({ autoIntervalSec = 8.0 } = {}) {
    this.attached = false;
    this.wrapperRoot = null;
    this.modelRoot = null;

    this.autoIntervalSec = Math.max(2.0, Number(autoIntervalSec) || 8.0);
    this.fadeInSec = 0.35;
    this.fadeOutSec = 0.40;

    this.boneMap = new Map();
    this.allBoneEntries = [];
    this.bones = {};
    this.fingers = [];
    this.hairPhys = [];
    this.skirtPhys = [];
    this.morphMeshes = [];
    this.morphCount = 0;

    this.elapsed = 0;
    this.idleTimer = 0;
    this.activeAnim = null;
    this.activeDuration = 3.8;
    this.animElapsed = 0;
    this.blendWeight = 0;
    this.animPlayCount = 0;
    this.lastAnimName = null;

    this.blinkTimer = 3.0;
    this.isBlinking = false;
    this.blinkProgress = 0;

    this._currentHeadYaw = 0;
    this._currentHeadPitch = 0;
    this._currentHeadRoll = 0;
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

  attach(wrapperRoot, modelRoot) {
    this.detach();
    if (!wrapperRoot || !modelRoot) return;

    this.wrapperRoot = wrapperRoot;
    this.modelRoot = modelRoot;
    wrapperRoot.updateMatrixWorld(true);

    const morphMeshes = [];
    let maxMorphs = 0;

    modelRoot.traverse((obj) => {
      if (obj.isSkinnedMesh) {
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

    this.morphMeshes = morphMeshes;
    this.morphCount = maxMorphs;

    this.bones = {
      hips: this._getBone(['Hips']),
      spine: this._getBone(['Spine']),
      spine1: this._getBone(['Spine1']),
      spine2: this._getBone(['Spine2']),
      neck: this._getBone(['Neck']),
      head: this._getBone(['Head']),
      eyeL: this._getBone(['Eye_L']),
      eyeR: this._getBone(['Eye_R']),
      jaw: this._getBone(['Jaw']),
      leftShoulder: this._getBone(['LeftShoulder']),
      leftArm: this._getBone(['LeftArm']),
      leftForeArm: this._getBone(['LeftForeArm']),
      leftHand: this._getBone(['LeftHand']),
      rightShoulder: this._getBone(['RightShoulder']),
      rightArm: this._getBone(['RightArm']),
      rightForeArm: this._getBone(['RightForeArm']),
      rightHand: this._getBone(['RightHand'])
    };

    const fingers = [];
    for (let i = 0; i < FINGER_SPECS.length; i++) {
      const [suffix, isRight, isThumb] = FINGER_SPECS[i];
      const entry = this._getBone([suffix]);
      if (entry) fingers.push({ entry, isRight, isThumb });
    }
    this.fingers = fingers;

    const hairPhys = [];
    const skirtPhys = [];
    for (let i = 0; i < this.allBoneEntries.length; i++) {
      const entry = this.allBoneEntries[i];
      const mHair = /^Phys_Hair_([A-Z0-9]+)_(\d+)$/i.exec(entry.name);
      if (mHair) {
        hairPhys.push({
          entry,
          seg: Number(mHair[2]) || 1,
          phase: hairPhys.length * 0.65
        });
        continue;
      }
      const mSkirt = /^Phys_Skirt_(\d+)_(\d+)$/i.exec(entry.name);
      if (mSkirt) {
        skirtPhys.push({
          entry,
          idx: Number(mSkirt[1]) || 0,
          seg: Number(mSkirt[2]) || 1,
          phase: (Number(mSkirt[1]) || 0) * 0.785
        });
      }
    }
    hairPhys.sort((a, b) => a.seg - b.seg);
    skirtPhys.sort((a, b) => a.seg - b.seg);
    this.hairPhys = hairPhys;
    this.skirtPhys = skirtPhys;

    this.elapsed = 0;
    this.idleTimer = 0;
    this.activeAnim = null;
    this.animElapsed = 0;
    this.blendWeight = 0;
    this.animPlayCount = 0;
    this.lastAnimName = null;
    this.blinkTimer = 2.8 + Math.random() * 2.2;
    this.isBlinking = false;
    this.blinkProgress = 0;
    this.attached = true;

    console.log(
      `[LobbyCharacterDirector] Attached V4.3 calm rig: bones=${this.allBoneEntries.length}, morphs=${this.morphCount}, autoInterval=${this.autoIntervalSec}s`
    );
  }

  detach() {
    this.attached = false;
    if (this.wrapperRoot) {
      this.wrapperRoot.position.set(0, 0, 0);
      this.wrapperRoot.rotation.y = 0;
    }
    this.wrapperRoot = null;
    this.modelRoot = null;
    this.boneMap.clear();
    this.allBoneEntries = [];
    this.bones = {};
    this.fingers = [];
    this.hairPhys = [];
    this.skirtPhys = [];
    this.morphMeshes = [];
    this.morphCount = 0;
    this.activeAnim = null;
    this.blendWeight = 0;
    this.idleTimer = 0;
  }

  triggerRandomAnimation(name = null) {
    if (!this.attached) return { triggered: false, name: null };

    let chosen = name && RANDOM_ANIM_NAMES.includes(name) ? name : null;
    if (!chosen) {
      const pool = RANDOM_ANIM_NAMES.filter((n) => n !== this.lastAnimName);
      chosen = pool[Math.floor(Math.random() * pool.length)] || RANDOM_ANIM_NAMES[0];
    }

    this.activeAnim = chosen;
    this.activeDuration = ANIM_DURATIONS[chosen] || 3.8;
    this.animElapsed = 0;
    this.blendWeight = 0;
    this.idleTimer = 0;
    this.animPlayCount += 1;
    this.lastAnimName = chosen;
    return { triggered: true, name: chosen };
  }

  _fillCalmPose(out) {
    const t = this.elapsed;
    const breath = Math.sin(t * 0.26 * Math.PI * 2.0);
    const sway = Math.sin(t * 0.17 * Math.PI * 2.0);

    out.rootX = 0;
    out.rootY = 0;
    out.rootYaw = 0;
    out.hipPosX = sway * 0.004;
    out.hipPosY = breath * 0.0025;

    setVec3(out.hipsE, breath * 0.008, 0.08 + sway * 0.015, 0.015 + sway * 0.01);
    setVec3(out.spineE, breath * 0.010, -0.02 + sway * 0.014, -sway * 0.008);
    setVec3(out.spine1E, -breath * 0.012, -0.02, -sway * 0.006);
    setVec3(out.spine2E, 0.02 - breath * 0.016, -0.02, -0.02 - sway * 0.006);

    const shLift = Math.max(0, breath) * 0.018;
    out.shLiftL = -shLift;
    out.shLiftR = shLift;

    setVec3(out.neckE, 0.01, -0.02, 0.01);
    setVec3(out.headE, 0.03, -0.05, 0.055);
    setVec3(out.eyeE, 0, 0, 0);

    // Asymmetrical charming Idol Pose: left hand behind hip, right forearm near upper waist
    setVec3(out.leftArm, 0.28, -0.88, 0.22);
    setVec3(out.leftForeArm, -0.46, -0.62, 0.38);
    setVec3(out.leftHand, -0.52, -0.42, 0.32);

    setVec3(out.rightArm, -0.30, -0.78, 0.48);
    setVec3(out.rightForeArm, 0.64, 0.14, 0.56);
    setVec3(out.rightHand, 0.38, 0.58, 0.52);

    out.fingerCurlL = 0.24;
    out.fingerCurlR = 0.15;
    out.hairAmpMul = 1.0;
    out.hairBiasX = 0.0;
    out.skirtAmpMul = 1.0;

    out.smile = Math.min(0.42, 0.24 + Math.max(0, breath) * 0.03);
    out.browUp = 0.0;
    out.browDown = 0.0;
    out.winkL = 0.0;
    out.winkR = 0.0;
    out.lookL = 0.0;
    out.lookR = 0.0;
    out.lookUp = 0.0;
    out.lookDown = 0.0;
  }

  _fillActiveAnimation(out) {
    lerpPose(_calmPose, _calmPose, 0, out); // copy calm baseline structure quickly via assign
    const p = clamp(this.animElapsed / Math.max(0.1, this.activeDuration), 0, 1);
    const anim = this.activeAnim;

    if (anim === 'run_left_right') {
      // Phase slices: 0..0.24 run right (+X), 0.24..0.72 run left (-X), 0.72..1.0 return center (0)
      let x = 0;
      let yaw = 0;
      let strideBlend = 1;
      if (p < 0.24) {
        const u = smoothstep(0, 0.24, p);
        x = u * 0.58;
        yaw = lerpNum(0.35, 0.94, smoothstep(0, 0.08, p)) * (1 - smoothstep(0.20, 0.24, p) * 0.45);
      } else if (p < 0.72) {
        const u = smoothstep(0.24, 0.72, p);
        x = lerpNum(0.58, -0.58, u);
        yaw = lerpNum(0.52, -0.94, smoothstep(0.24, 0.34, p)) * (1 - smoothstep(0.67, 0.72, p) * 0.45);
      } else {
        const u = smoothstep(0.72, 1.0, p);
        x = lerpNum(-0.58, 0, u);
        yaw = lerpNum(-0.52, 0.88, smoothstep(0.72, 0.82, p)) * (1 - smoothstep(0.92, 1.0, p));
      }
      if (p > 0.92) strideBlend = 1 - smoothstep(0.92, 1.0, p);

      const stridePhase = p * Math.PI * 12;
      const bounce = Math.abs(Math.sin(stridePhase)) * 0.042 * strideBlend;
      const s = Math.sin(stridePhase) * strideBlend;

      out.rootX = x;
      out.rootY = Math.min(0.052, bounce + 0.008 * strideBlend);
      out.rootYaw = yaw;
      out.hipPosX = 0;
      out.hipPosY = bounce * 0.15;

      setVec3(out.hipsE, 0.06, s * 0.18, s * 0.05);
      setVec3(out.spineE, 0.14, -s * 0.08, 0);
      setVec3(out.spine1E, 0.12, -s * 0.10, 0);
      setVec3(out.spine2E, 0.10, -s * 0.14, 0);
      out.shLiftL = s * 0.06;
      out.shLiftR = -s * 0.06;

      setVec3(out.neckE, -0.10, -yaw * 0.12, 0);
      setVec3(out.headE, -0.12, -yaw * 0.18, s * 0.04);
      setVec3(out.eyeE, 0, -yaw * 0.08, 0);

      // Energetic alternating bent arms
      setVec3(out.leftArm, 0.24, -0.62, 0.12 + s * 0.68);
      setVec3(out.leftForeArm, -0.16, 0.18 + Math.max(0, s) * 0.55, 0.84);
      setVec3(out.leftHand, -0.12, 0.35 + Math.max(0, s) * 0.48, 0.78);

      setVec3(out.rightArm, -0.24, -0.62, 0.12 - s * 0.68);
      setVec3(out.rightForeArm, 0.16, 0.18 + Math.max(0, -s) * 0.55, 0.84);
      setVec3(out.rightHand, 0.12, 0.35 + Math.max(0, -s) * 0.48, 0.78);

      out.fingerCurlL = 0.55;
      out.fingerCurlR = 0.55;
      out.hairAmpMul = 2.4;
      out.hairBiasX = -0.22;
      out.skirtAmpMul = 2.4;
      out.smile = 0.40;
      out.browUp = 0.24;
      out.lookR = yaw > 0.2 ? 0.22 : 0;
      out.lookL = yaw < -0.2 ? 0.22 : 0;
      return;
    }

    if (anim === 'wave_hello') {
      const env = Math.sin(p * Math.PI);
      const wave = Math.sin(p * Math.PI * 6);
      out.rootX = -0.05 * env;
      out.rootY = 0.022 * env;
      out.rootYaw = -0.10 * env;
      out.hipPosX = -0.008 * env;
      out.hipPosY = 0.004 * env;

      setVec3(out.hipsE, 0.02, -0.06, -0.04);
      setVec3(out.spineE, 0.02, 0.04, 0.03);
      setVec3(out.spine1E, 0.0, 0.03, 0.02);
      setVec3(out.spine2E, -0.02, 0.03, 0.02);
      out.shLiftL = -0.01;
      out.shLiftR = 0.06;

      setVec3(out.neckE, 0.02, 0.04, -0.04);
      setVec3(out.headE, 0.02, 0.06, -0.12);
      setVec3(out.eyeE, 0, 0, 0);

      // Left arm on hip, right arm raised high waving cleanly
      setVec3(out.leftArm, 0.34, -0.82, 0.26);
      setVec3(out.leftForeArm, -0.66, -0.26, 0.46);
      setVec3(out.leftHand, -0.70, -0.15, 0.42);

      setVec3(out.rightArm, -0.74, 0.24, 0.34);
      setVec3(out.rightForeArm, -0.44 + wave * 0.34, 0.80, 0.24);
      setVec3(out.rightHand, -0.28 + wave * 0.46, 0.86, 0.22);

      out.fingerCurlL = 0.28;
      out.fingerCurlR = 0.06;
      out.hairAmpMul = 1.6;
      out.hairBiasX = 0.0;
      out.skirtAmpMul = 1.4;
      out.smile = 0.40;
      out.browUp = 0.22;
      out.winkR = smoothstep(0.28, 0.45, p) * (1 - smoothstep(0.55, 0.72, p)) * 0.88;
      return;
    }

    if (anim === 'curious_peek') {
      const peek = Math.sin(p * Math.PI * 2);
      const env = Math.sin(p * Math.PI);
      out.rootX = peek * 0.16;
      out.rootY = 0.014 * env;
      out.rootYaw = -peek * 0.12;
      out.hipPosX = peek * 0.008;
      out.hipPosY = 0.002;

      setVec3(out.hipsE, 0.04, peek * 0.06, -peek * 0.04);
      setVec3(out.spineE, 0.08, peek * 0.06, -peek * 0.05);
      setVec3(out.spine1E, 0.08, peek * 0.05, -peek * 0.06);
      setVec3(out.spine2E, 0.06, peek * 0.06, -peek * 0.08);
      out.shLiftL = 0.02;
      out.shLiftR = -0.02;

      setVec3(out.neckE, 0.02, peek * 0.08, -peek * 0.08);
      setVec3(out.headE, 0.03, peek * 0.16, -peek * 0.22);
      setVec3(out.eyeE, 0, peek * 0.22, 0);

      // Cute tucked peeking hands near chest/waist
      setVec3(out.leftArm, 0.26, -0.74, 0.56);
      setVec3(out.leftForeArm, -0.70, 0.44, 0.54);
      setVec3(out.leftHand, -0.58, 0.58, 0.52);

      setVec3(out.rightArm, -0.26, -0.74, 0.56);
      setVec3(out.rightForeArm, 0.70, 0.44, 0.54);
      setVec3(out.rightHand, 0.58, 0.58, 0.52);

      out.fingerCurlL = 0.28;
      out.fingerCurlR = 0.28;
      out.hairAmpMul = 1.7;
      out.hairBiasX = 0.04;
      out.skirtAmpMul = 1.5;
      out.smile = 0.30;
      out.browUp = 0.32;
      out.lookR = clamp(peek, 0, 1) * 0.55;
      out.lookL = clamp(-peek, 0, 1) * 0.55;
      return;
    }

    if (anim === 'happy_hop_cheer') {
      const hopWave = Math.abs(Math.sin(p * Math.PI * 2));
      const sway = Math.sin(p * Math.PI * 2);
      out.rootX = sway * 0.04;
      out.rootY = Math.min(0.054, hopWave * 0.052);
      out.rootYaw = sway * 0.10;
      out.hipPosX = 0;
      out.hipPosY = hopWave * 0.008;

      setVec3(out.hipsE, -0.03 * hopWave, sway * 0.08, sway * 0.03);
      setVec3(out.spineE, -0.02 * hopWave, sway * 0.04, 0);
      setVec3(out.spine1E, -0.03, 0, 0);
      setVec3(out.spine2E, -0.04, 0, 0);
      out.shLiftL = -0.06 - hopWave * 0.04;
      out.shLiftR = 0.06 + hopWave * 0.04;

      setVec3(out.neckE, -0.03, 0, 0);
      setVec3(out.headE, -0.05, sway * 0.06, -sway * 0.08);
      setVec3(out.eyeE, -0.05, 0, 0);

      // Cheer V-arms bouncing up happily
      const bounceLift = hopWave * 0.16;
      setVec3(out.leftArm, 0.66, 0.48 + bounceLift, 0.36);
      setVec3(out.leftForeArm, 0.42, 0.86 + bounceLift * 0.4, 0.22);
      setVec3(out.leftHand, 0.34, 0.90, 0.18);

      setVec3(out.rightArm, -0.66, 0.48 + bounceLift, 0.36);
      setVec3(out.rightForeArm, -0.42, 0.86 + bounceLift * 0.4, 0.22);
      setVec3(out.rightHand, -0.34, 0.90, 0.18);

      out.fingerCurlL = 0.14;
      out.fingerCurlR = 0.14;
      out.hairAmpMul = 2.6;
      out.hairBiasX = -0.10 * hopWave;
      out.skirtAmpMul = 2.6;
      out.smile = 0.42;
      out.browUp = 0.28;
      return;
    }

    // shy_sway
    const shyOsc = Math.sin(p * Math.PI * 4);
    const env = Math.sin(p * Math.PI);
    out.rootX = shyOsc * 0.07 * env;
    out.rootY = 0.01 * env;
    out.rootYaw = shyOsc * 0.26 * env;
    out.hipPosX = shyOsc * 0.008;
    out.hipPosY = -0.004 * env;

    setVec3(out.hipsE, 0.04, shyOsc * 0.16, shyOsc * 0.04);
    setVec3(out.spineE, 0.05, shyOsc * 0.08, 0);
    setVec3(out.spine1E, 0.04, -shyOsc * 0.04, 0);
    setVec3(out.spine2E, 0.06, -shyOsc * 0.06, 0);
    out.shLiftL = 0.07 * env;
    out.shLiftR = -0.07 * env;

    setVec3(out.neckE, 0.06, -shyOsc * 0.08, 0);
    setVec3(out.headE, 0.14, -shyOsc * 0.12, shyOsc * 0.14);
    setVec3(out.eyeE, -0.10, shyOsc * 0.08, 0);

    // Shy clasped hands gently rocking together in front of waist
    setVec3(out.leftArm, 0.22, -0.82, 0.52);
    setVec3(out.leftForeArm, -0.74, -0.18, 0.64);
    setVec3(out.leftHand, -0.55, -0.05, 0.72);

    setVec3(out.rightArm, -0.22, -0.82, 0.52);
    setVec3(out.rightForeArm, 0.74, -0.18, 0.64);
    setVec3(out.rightHand, 0.55, -0.05, 0.72);

    out.fingerCurlL = 0.36;
    out.fingerCurlR = 0.36;
    out.hairAmpMul = 1.7;
    out.hairBiasX = 0.06;
    out.skirtAmpMul = 1.6;
    out.smile = 0.34;
    out.browUp = 0.16;
    out.lookUp = 0.36 * env;
  }

  _aimBoneWorld(entry, targetArr) {
    if (!entry) return;
    const bone = entry.bone;
    bone.quaternion.copy(entry.restQuat);

    if (bone.parent) {
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldQuaternion(_qParentW);
    } else {
      _qParentW.identity();
    }

    _qWorldRest.multiplyQuaternions(_qParentW, entry.restQuat).normalize();
    _vCurW.copy(_vUp).applyQuaternion(_qWorldRest).normalize();

    _vTargetW.set(targetArr[0], targetArr[1], targetArr[2]);
    if (_vTargetW.lengthSq() < 1e-6) {
      _vTargetW.set(0, -1, 0);
    }
    _vTargetW.normalize().applyQuaternion(_qRootW).normalize();
    _qDeltaW.setFromUnitVectors(_vCurW, _vTargetW);

    _qParentWInv.copy(_qParentW).invert();
    _qTargetLocal.multiplyQuaternions(_qParentWInv, _qDeltaW).multiply(_qWorldRest).normalize();
    bone.quaternion.copy(_qTargetLocal);
    bone.updateMatrixWorld(false);
  }

  _applyWorldEuler(entry, rx, ry, rz) {
    if (!entry) return;
    const bone = entry.bone;
    bone.quaternion.copy(entry.restQuat);

    if (bone.parent) {
      bone.parent.updateWorldMatrix(true, false);
      bone.parent.getWorldQuaternion(_qParentW);
    } else {
      _qParentW.identity();
    }

    _qWorldRest.multiplyQuaternions(_qParentW, entry.restQuat).normalize();
    _qDeltaLocalW.setFromEuler(_eTmp.set(rx, ry, rz, 'YXZ'));
    _qDeltaW.multiplyQuaternions(_qRootW, _qDeltaLocalW).multiply(_qRootWInv).normalize();

    _qParentWInv.copy(_qParentW).invert();
    _qTargetLocal.multiplyQuaternions(_qParentWInv, _qDeltaW).multiply(_qWorldRest).normalize();
    bone.quaternion.copy(_qTargetLocal);
    bone.updateMatrixWorld(false);
  }

  update(dt) {
    if (!this.attached || !this.wrapperRoot || !this.modelRoot) return;
    const cdt = clamp(dt || 0.016, 0.001, 0.05);
    this.elapsed += cdt;

    // 1. Update random animation timer (trigger every 8.0s while calm)
    if (!this.activeAnim) {
      this.idleTimer += cdt;
      this.blendWeight = 0;
      if (this.idleTimer >= this.autoIntervalSec) {
        this.triggerRandomAnimation();
      }
    } else {
      this.animElapsed += cdt;
      if (this.animElapsed >= this.activeDuration) {
        this.activeAnim = null;
        this.animElapsed = 0;
        this.blendWeight = 0;
        this.idleTimer = 0;
      } else {
        const wIn = smoothstep(0, this.fadeInSec, this.animElapsed);
        const wOut = 1 - smoothstep(this.activeDuration - this.fadeOutSec, this.activeDuration, this.animElapsed);
        this.blendWeight = wIn * wOut;
      }
    }

    // 2. Build Calm Idol Pose + optional active random animation blend
    this._fillCalmPose(_calmPose);
    if (this.activeAnim && this.blendWeight > 0.001) {
      this._fillActiveAnimation(_animPose);
      lerpPose(_calmPose, _animPose, this.blendWeight, _finalPose);
    } else {
      lerpPose(_calmPose, _calmPose, 0, _finalPose);
    }

    // 3. Apply wrapperRoot horizontal position/bounce/turn cleanly (skirt hem safely behind 64px dock)
    this.wrapperRoot.position.set(_finalPose.rootX, Math.min(0.055, _finalPose.rootY), 0);
    this.wrapperRoot.rotation.y = _finalPose.rootYaw;
    this.wrapperRoot.updateMatrixWorld(true);
    this.wrapperRoot.getWorldQuaternion(_qRootW);
    _qRootWInv.copy(_qRootW).invert();

    const b = this.bones;

    // 4. Spine, Torso, Shoulders, Neck, Head & Eye bones
    if (b.hips) {
      b.hips.bone.position.set(
        b.hips.restPos.x + _finalPose.hipPosX,
        b.hips.restPos.y + _finalPose.hipPosY,
        b.hips.restPos.z
      );
      this._applyWorldEuler(b.hips, _finalPose.hipsE[0], _finalPose.hipsE[1], _finalPose.hipsE[2]);
    }
    this._applyWorldEuler(b.spine, _finalPose.spineE[0], _finalPose.spineE[1], _finalPose.spineE[2]);
    this._applyWorldEuler(b.spine1, _finalPose.spine1E[0], _finalPose.spine1E[1], _finalPose.spine1E[2]);
    this._applyWorldEuler(b.spine2, _finalPose.spine2E[0], _finalPose.spine2E[1], _finalPose.spine2E[2]);

    this._applyWorldEuler(b.leftShoulder, 0, 0, _finalPose.shLiftL);
    this._applyWorldEuler(b.rightShoulder, 0, 0, _finalPose.shLiftR);

    this._applyWorldEuler(b.neck, _finalPose.neckE[0], _finalPose.neckE[1], _finalPose.neckE[2]);
    this._applyWorldEuler(b.head, _finalPose.headE[0], _finalPose.headE[1], _finalPose.headE[2]);
    this._currentHeadPitch = _finalPose.headE[0];
    this._currentHeadYaw = _finalPose.headE[1];
    this._currentHeadRoll = _finalPose.headE[2];

    this._applyWorldEuler(b.eyeL, _finalPose.eyeE[0], _finalPose.eyeE[1], _finalPose.eyeE[2]);
    this._applyWorldEuler(b.eyeR, _finalPose.eyeE[0], _finalPose.eyeE[1], _finalPose.eyeE[2]);

    // 5. Arms, Forearms & Hands via world-space aiming
    this._aimBoneWorld(b.leftArm, _finalPose.leftArm);
    this._aimBoneWorld(b.leftForeArm, _finalPose.leftForeArm);
    this._aimBoneWorld(b.leftHand, _finalPose.leftHand);

    this._aimBoneWorld(b.rightArm, _finalPose.rightArm);
    this._aimBoneWorld(b.rightForeArm, _finalPose.rightForeArm);
    this._aimBoneWorld(b.rightHand, _finalPose.rightHand);

    // 6. Soft Finger Curls (negative X folds fingers inward into palm cleanly)
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      const curl = f.isRight ? _finalPose.fingerCurlR : _finalPose.fingerCurlL;
      if (f.isThumb) {
        const tz = f.isRight ? -curl * 0.35 : curl * 0.35;
        _qDeltaW.setFromEuler(_eFinger.set(-curl * 0.55, 0, tz, 'XYZ'));
      } else {
        _qDeltaW.setFromEuler(_eFinger.set(-curl, 0, 0, 'XYZ'));
      }
      f.entry.bone.quaternion.multiplyQuaternions(f.entry.restQuat, _qDeltaW).normalize();
    }

    // 7. Subtle Hair (15) & Skirt (16) Secondary Sway
    const t = this.elapsed;
    const hMul = _finalPose.hairAmpMul;
    const hBias = _finalPose.hairBiasX;
    for (let i = 0; i < this.hairPhys.length; i++) {
      const h = this.hairPhys[i];
      const amp = h.seg * 0.016 * hMul;
      this._applyWorldEuler(
        h.entry,
        Math.sin(t * 1.45 * Math.min(2.2, hMul) + h.phase) * amp + hBias * h.seg * 0.35,
        0,
        Math.cos(t * 1.15 * Math.min(2.0, hMul) + h.phase) * amp * 0.75
      );
    }
    const sMul = _finalPose.skirtAmpMul;
    for (let i = 0; i < this.skirtPhys.length; i++) {
      const sk = this.skirtPhys[i];
      const amp = sk.seg * 0.014 * sMul;
      this._applyWorldEuler(
        sk.entry,
        Math.sin(t * 1.25 * Math.min(2.2, sMul) + sk.phase) * amp,
        0,
        Math.cos(t * 1.05 * Math.min(2.0, sMul) + sk.phase) * amp * 0.65
      );
    }

    // 8. Natural Blinking (2.8 - 5.0s, 160ms sine) + Facial Morphs + Hard Solid GLB Lock
    this.blinkTimer -= cdt;
    if (this.blinkTimer <= 0 && !this.isBlinking) {
      this.isBlinking = true;
      this.blinkProgress = 0;
      this.blinkTimer = 2.8 + Math.random() * 2.2;
    }
    let autoBlink = 0;
    if (this.isBlinking) {
      this.blinkProgress += cdt / 0.16;
      if (this.blinkProgress >= 1) {
        this.isBlinking = false;
      } else {
        autoBlink = Math.sin(this.blinkProgress * Math.PI);
      }
    }

    const blinkL = clamp(Math.max(autoBlink, _finalPose.winkL), 0, 1);
    const blinkR = clamp(Math.max(autoBlink, _finalPose.winkR), 0, 1);
    const smileVal = clamp(_finalPose.smile, 0, 0.42);

    for (let i = 0; i < this.morphMeshes.length; i++) {
      const { inf, idx } = this.morphMeshes[i];
      if (idx.eyeBlinkLeft !== undefined) inf[idx.eyeBlinkLeft] = blinkL;
      if (idx.eyeBlinkRight !== undefined) inf[idx.eyeBlinkRight] = blinkR;
      if (idx.eyeLookRight !== undefined) inf[idx.eyeLookRight] = clamp(_finalPose.lookR, 0, 0.65);
      if (idx.eyeLookLeft !== undefined) inf[idx.eyeLookLeft] = clamp(_finalPose.lookL, 0, 0.65);
      if (idx.eyeLookUp !== undefined) inf[idx.eyeLookUp] = clamp(_finalPose.lookUp, 0, 0.65);
      if (idx.eyeLookDown !== undefined) inf[idx.eyeLookDown] = clamp(_finalPose.lookDown, 0, 0.65);
      if (idx.mouthSmile !== undefined) inf[idx.mouthSmile] = smileVal;
      if (idx.browUp !== undefined) inf[idx.browUp] = clamp(_finalPose.browUp, 0, 0.5);
      if (idx.browDown !== undefined) inf[idx.browDown] = clamp(_finalPose.browDown, 0, 0.4);
      if (idx.mouthOpen !== undefined) inf[idx.mouthOpen] = 0.0;
    }

    if (b.jaw) {
      b.jaw.bone.quaternion.copy(b.jaw.restQuat);
    }
  }

  getState() {
    return {
      attached: this.attached,
      state: this.activeAnim ? 'ANIMATING' : 'CALM',
      poseName: 'charming_idol',
      activeAnim: this.activeAnim,
      animProgress: this.activeAnim
        ? Number(clamp(this.animElapsed / Math.max(0.1, this.activeDuration), 0, 1).toFixed(3))
        : 0,
      blendWeight: Number(this.blendWeight.toFixed(3)),
      idleTimerSec: Number(this.idleTimer.toFixed(2)),
      autoIntervalSec: this.autoIntervalSec,
      animPlayCount: this.animPlayCount,
      lastAnimName: this.lastAnimName,
      rigBones: this.allBoneEntries.length,
      morphCount: this.morphCount,
      rootX: this.wrapperRoot ? Number(this.wrapperRoot.position.x.toFixed(3)) : 0,
      rootY: this.wrapperRoot ? Number(this.wrapperRoot.position.y.toFixed(3)) : 0,
      rootYaw: this.wrapperRoot ? Number(this.wrapperRoot.rotation.y.toFixed(3)) : 0,
      mouseTracking: false
    };
  }

  getMorphDebug() {
    const out = {
      eyeBlinkLeft: 0,
      eyeBlinkRight: 0,
      eyeLookUp: 0,
      eyeLookDown: 0,
      eyeLookLeft: 0,
      eyeLookRight: 0,
      mouthSmile: 0,
      mouthOpen: 0,
      browUp: 0,
      browDown: 0,
      jawLocked: true,
      headYaw: Number(this._currentHeadYaw.toFixed(4)),
      headPitch: Number(this._currentHeadPitch.toFixed(4)),
      headRoll: Number(this._currentHeadRoll.toFixed(4))
    };

    for (let i = 0; i < this.morphMeshes.length; i++) {
      const { inf, idx } = this.morphMeshes[i];
      if (idx.eyeBlinkLeft !== undefined) out.eyeBlinkLeft = Number(Math.max(out.eyeBlinkLeft, inf[idx.eyeBlinkLeft] || 0).toFixed(4));
      if (idx.eyeBlinkRight !== undefined) out.eyeBlinkRight = Number(Math.max(out.eyeBlinkRight, inf[idx.eyeBlinkRight] || 0).toFixed(4));
      if (idx.eyeLookUp !== undefined) out.eyeLookUp = Number(Math.max(out.eyeLookUp, inf[idx.eyeLookUp] || 0).toFixed(4));
      if (idx.eyeLookDown !== undefined) out.eyeLookDown = Number(Math.max(out.eyeLookDown, inf[idx.eyeLookDown] || 0).toFixed(4));
      if (idx.eyeLookLeft !== undefined) out.eyeLookLeft = Number(Math.max(out.eyeLookLeft, inf[idx.eyeLookLeft] || 0).toFixed(4));
      if (idx.eyeLookRight !== undefined) out.eyeLookRight = Number(Math.max(out.eyeLookRight, inf[idx.eyeLookRight] || 0).toFixed(4));
      if (idx.mouthSmile !== undefined) out.mouthSmile = Number(Math.max(out.mouthSmile, inf[idx.mouthSmile] || 0).toFixed(4));
      if (idx.mouthOpen !== undefined) out.mouthOpen = Number(Math.max(out.mouthOpen, inf[idx.mouthOpen] || 0).toFixed(4));
      if (idx.browUp !== undefined) out.browUp = Number(Math.max(out.browUp, inf[idx.browUp] || 0).toFixed(4));
      if (idx.browDown !== undefined) out.browDown = Number(Math.max(out.browDown, inf[idx.browDown] || 0).toFixed(4));
    }

    if (this.bones.jaw) {
      const dot = Math.abs(this.bones.jaw.bone.quaternion.dot(this.bones.jaw.restQuat));
      out.jawLocked = dot > 0.9999;
    }

    return out;
  }
}
