/**
 * RAPSONYX Interactive Idle Pose Controller V4 (Precision Re-Rig V4.3)
 * - 3 presets (relaxed_idol [default], hands_waist, chest_pose)
 * - World-space bone aiming & Euler delta solver (immune to Blender bone roll)
 * - 0.28 Hz breathing & waist sway, smooth pointer/tap Head (35% Neck + 65% Head) + Eye tracking
 * - Natural random blinking (2.8-5.2s, 160ms), subtle wind sway across 15 Hair & 16 Skirt bones
 * - Hard Solid GLB lock: mouthOpen === 0.0, mouthSmile <= 0.42, Jaw locked on restQuat
 * - Zero per-frame THREE.js allocations (60 FPS clean)
 */

import * as THREE from 'three';

export const IDLE_PRESETS = Object.freeze({
  relaxed_idol: Object.freeze({
    leftArm: Object.freeze([0.24, -0.95, 0.14]),
    leftForeArm: Object.freeze([-0.08, -0.92, 0.38]),
    leftHand: Object.freeze([-0.12, -0.88, 0.45]),
    rightArm: Object.freeze([-0.24, -0.95, 0.14]),
    rightForeArm: Object.freeze([0.08, -0.92, 0.38]),
    rightHand: Object.freeze([0.12, -0.88, 0.45]),
    fingerCurl: 0.22,
    headTiltZ: 0.04
  }),
  hands_waist: Object.freeze({
    leftArm: Object.freeze([0.30, -0.88, 0.36]),
    leftForeArm: Object.freeze([-0.68, -0.45, 0.58]),
    leftHand: Object.freeze([-0.78, -0.25, 0.56]),
    rightArm: Object.freeze([-0.30, -0.88, 0.36]),
    rightForeArm: Object.freeze([0.68, -0.45, 0.58]),
    rightHand: Object.freeze([0.78, -0.25, 0.56]),
    fingerCurl: 0.28,
    headTiltZ: -0.03
  }),
  chest_pose: Object.freeze({
    leftArm: Object.freeze([0.35, -0.65, 0.65]),
    leftForeArm: Object.freeze([-0.85, 0.30, 0.45]),
    leftHand: Object.freeze([-0.90, 0.35, 0.26]),
    rightArm: Object.freeze([-0.35, -0.65, 0.65]),
    rightForeArm: Object.freeze([0.85, 0.30, 0.45]),
    rightHand: Object.freeze([0.90, 0.35, 0.26]),
    fingerCurl: 0.18,
    headTiltZ: 0.03
  })
});

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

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

export class IdlePoseControllerV4 {
  constructor() {
    this.attached = false;
    this.modelRoot = null;
    this.presetName = 'relaxed_idol';
    this.preset = IDLE_PRESETS.relaxed_idol;

    this.bones = {};
    this.fingers = [];
    this.hairPhys = [];
    this.skirtPhys = [];
    this.morphMeshes = [];

    // Smooth pointer / touch gaze normalized (-1..+1, +X right, +Y up)
    this.targetGazeX = 0;
    this.targetGazeY = 0;
    this.smoothGazeX = 0;
    this.smoothGazeY = 0;
    this.isTouchGaze = false;
    this.lastTouchGazeMs = 0;

    // Breathing & blink automation
    this.elapsed = 0;
    this.blinkTimer = 3.2;
    this.isBlinking = false;
    this.blinkProgress = 0;
  }

  setPreset(name = 'relaxed_idol') {
    if (IDLE_PRESETS[name]) {
      this.presetName = name;
      this.preset = IDLE_PRESETS[name];
      return true;
    }
    return false;
  }

  getPresetName() {
    return this.presetName;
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

  attach(modelRoot, getBoneFn, allBoneEntries, morphMeshes) {
    this.detach();
    if (!modelRoot || typeof getBoneFn !== 'function') return;

    this.modelRoot = modelRoot;
    this.morphMeshes = morphMeshes || [];
    this.bones = {
      hips: getBoneFn(['Hips']),
      spine: getBoneFn(['Spine']),
      spine1: getBoneFn(['Spine1']),
      spine2: getBoneFn(['Spine2']),
      neck: getBoneFn(['Neck']),
      head: getBoneFn(['Head']),
      eyeL: getBoneFn(['Eye_L']),
      eyeR: getBoneFn(['Eye_R']),
      jaw: getBoneFn(['Jaw']),
      leftShoulder: getBoneFn(['LeftShoulder']),
      leftArm: getBoneFn(['LeftArm']),
      leftForeArm: getBoneFn(['LeftForeArm']),
      leftHand: getBoneFn(['LeftHand']),
      rightShoulder: getBoneFn(['RightShoulder']),
      rightArm: getBoneFn(['RightArm']),
      rightForeArm: getBoneFn(['RightForeArm']),
      rightHand: getBoneFn(['RightHand'])
    };

    const fingers = [];
    for (let i = 0; i < FINGER_SPECS.length; i++) {
      const [suffix, isRight, isThumb] = FINGER_SPECS[i];
      const entry = getBoneFn([suffix]);
      if (entry) fingers.push({ entry, isRight, isThumb });
    }
    this.fingers = fingers;

    const hairPhys = [];
    const skirtPhys = [];
    for (let i = 0; i < allBoneEntries.length; i++) {
      const entry = allBoneEntries[i];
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
    this.blinkTimer = 2.8 + Math.random() * 2.4;
    this.isBlinking = false;
    this.blinkProgress = 0;
    this.attached = true;
  }

  detach() {
    this.attached = false;
    this.modelRoot = null;
    this.bones = {};
    this.fingers = [];
    this.hairPhys = [];
    this.skirtPhys = [];
    this.morphMeshes = [];
  }

  /**
   * Aligns bone's rest +Y axis in world space toward targetArr direction (character-facing world space)
   * without twisting along bone roll: qLocal = qParentInv * qDelta * qParent * qRest
   */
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

    _vTargetW.set(targetArr[0], targetArr[1], targetArr[2]).normalize().applyQuaternion(_qRootW).normalize();
    _qDeltaW.setFromUnitVectors(_vCurW, _vTargetW);

    _qParentWInv.copy(_qParentW).invert();
    _qTargetLocal.multiplyQuaternions(_qParentWInv, _qDeltaW).multiply(_qWorldRest).normalize();
    bone.quaternion.copy(_qTargetLocal);
    bone.updateMatrixWorld(false);
  }

  /**
   * Applies world-space Euler delta around YXZ on top of restQuat:
   * qLocal = qParentInv * qDeltaWorld * qParent * qRest
   */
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
    if (!this.attached || !this.modelRoot) return;
    const nowMs = performance.now();
    const cdt = clamp(dt || 0.016, 0.001, 0.05);
    this.elapsed += cdt;

    // 4s auto-recenter for mobile tap gaze
    if (this.isTouchGaze && nowMs - this.lastTouchGazeMs > 4000) {
      this.targetGazeX = 0;
      this.targetGazeY = 0;
      this.isTouchGaze = false;
    }

    const gazeRate = 1 - Math.exp(-8.5 * cdt);
    this.smoothGazeX = THREE.MathUtils.lerp(this.smoothGazeX, this.targetGazeX, gazeRate);
    this.smoothGazeY = THREE.MathUtils.lerp(this.smoothGazeY, this.targetGazeY, gazeRate);

    this.modelRoot.updateWorldMatrix(true, false);
    this.modelRoot.getWorldQuaternion(_qRootW);
    _qRootWInv.copy(_qRootW).invert();

    const preset = this.preset;
    const b = this.bones;

    // 1. Soft 0.28 Hz breathing & waist sway across Hips, Spine, Spine1, Spine2 & Shoulders
    const breathPhase = this.elapsed * 0.28 * Math.PI * 2.0;
    const breath = Math.sin(breathPhase);
    const sway = Math.sin(this.elapsed * 0.19 * Math.PI * 2.0);
    const nx = this.smoothGazeX;
    const ny = this.smoothGazeY;

    if (b.hips) {
      b.hips.bone.position.set(
        b.hips.restPos.x + sway * 0.004,
        b.hips.restPos.y + breath * 0.0025,
        b.hips.restPos.z
      );
      this._applyWorldEuler(b.hips, breath * 0.008, sway * 0.015 + nx * 0.03, sway * 0.012);
    }
    this._applyWorldEuler(b.spine, breath * 0.012, sway * 0.018 + nx * 0.025, -sway * 0.008);
    this._applyWorldEuler(b.spine1, -breath * 0.014, nx * 0.03, -sway * 0.006);
    this._applyWorldEuler(b.spine2, -breath * 0.018, nx * 0.035, -sway * 0.006);

    const shLift = Math.max(0, breath) * 0.018;
    this._applyWorldEuler(b.leftShoulder, 0, 0, -shLift);
    this._applyWorldEuler(b.rightShoulder, 0, 0, shLift);

    // 2. Mouse Look-At: Neck (35%) & Head (65%) + headTiltZ
    const totalYaw = nx * 0.38;
    const totalPitch = -ny * 0.20;
    this._applyWorldEuler(b.neck, totalPitch * 0.35, totalYaw * 0.35, 0);
    this._applyWorldEuler(b.head, totalPitch * 0.65, totalYaw * 0.65, preset.headTiltZ);

    // 3. Eye Bones (Eye_L / Eye_R) look-at
    const eyePitch = -ny * 0.14;
    const eyeYaw = nx * 0.22;
    this._applyWorldEuler(b.eyeL, eyePitch, eyeYaw, 0);
    this._applyWorldEuler(b.eyeR, eyePitch, eyeYaw, 0);

    // 4. Arms, Forearms & Hands in parent->child order via world-space aiming
    this._aimBoneWorld(b.leftArm, preset.leftArm);
    this._aimBoneWorld(b.leftForeArm, preset.leftForeArm);
    this._aimBoneWorld(b.leftHand, preset.leftHand);

    this._aimBoneWorld(b.rightArm, preset.rightArm);
    this._aimBoneWorld(b.rightForeArm, preset.rightForeArm);
    this._aimBoneWorld(b.rightHand, preset.rightHand);

    // 5. Gentle finger curl according to preset.fingerCurl
    const curl = preset.fingerCurl;
    for (let i = 0; i < this.fingers.length; i++) {
      const f = this.fingers[i];
      if (f.isThumb) {
        const tz = f.isRight ? -curl * 0.35 : curl * 0.35;
        _qDeltaW.setFromEuler(_eFinger.set(-curl * 0.55, 0, tz, 'XYZ'));
      } else {
        _qDeltaW.setFromEuler(_eFinger.set(-curl, 0, 0, 'XYZ'));
      }
      f.entry.bone.quaternion.multiplyQuaternions(f.entry.restQuat, _qDeltaW).normalize();
    }

    // 6. Subtle wind micro-sway across 15 Hair & 16 Skirt bones by segment depth
    const t = this.elapsed;
    for (let i = 0; i < this.hairPhys.length; i++) {
      const h = this.hairPhys[i];
      const amp = h.seg * 0.016;
      this._applyWorldEuler(
        h.entry,
        Math.sin(t * 1.45 + h.phase) * amp,
        0,
        Math.cos(t * 1.15 + h.phase) * amp * 0.75
      );
    }
    for (let i = 0; i < this.skirtPhys.length; i++) {
      const sk = this.skirtPhys[i];
      const amp = sk.seg * 0.014;
      this._applyWorldEuler(
        sk.entry,
        Math.sin(t * 1.25 + sk.phase) * amp,
        0,
        Math.cos(t * 1.05 + sk.phase) * amp * 0.65
      );
    }

    // 7. Random Blink (2.8 - 5.2s, 160ms sine curve) + Eye Look + Idle Smile + Hard Solid Mouth Lock
    this.blinkTimer -= cdt;
    if (this.blinkTimer <= 0 && !this.isBlinking) {
      this.isBlinking = true;
      this.blinkProgress = 0;
      this.blinkTimer = 2.8 + Math.random() * 2.4;
    }
    let blinkVal = 0;
    if (this.isBlinking) {
      this.blinkProgress += cdt / 0.16;
      if (this.blinkProgress >= 1) {
        this.isBlinking = false;
      } else {
        blinkVal = Math.sin(this.blinkProgress * Math.PI);
      }
    }

    const lookRight = clamp(nx, 0, 1) * 0.55;
    const lookLeft = clamp(-nx, 0, 1) * 0.55;
    const lookUp = clamp(ny, 0, 1) * 0.55;
    const lookDown = clamp(-ny, 0, 1) * 0.55;
    const idleSmile = Math.min(0.42, 0.16 + Math.max(0, breath) * 0.04);

    for (let i = 0; i < this.morphMeshes.length; i++) {
      const { inf, idx } = this.morphMeshes[i];
      if (idx.eyeBlinkLeft !== undefined) inf[idx.eyeBlinkLeft] = blinkVal;
      if (idx.eyeBlinkRight !== undefined) inf[idx.eyeBlinkRight] = blinkVal;
      if (idx.eyeLookRight !== undefined) inf[idx.eyeLookRight] = lookRight;
      if (idx.eyeLookLeft !== undefined) inf[idx.eyeLookLeft] = lookLeft;
      if (idx.eyeLookUp !== undefined) inf[idx.eyeLookUp] = lookUp;
      if (idx.eyeLookDown !== undefined) inf[idx.eyeLookDown] = lookDown;
      if (idx.mouthSmile !== undefined) inf[idx.mouthSmile] = idleSmile;
      if (idx.browUp !== undefined) inf[idx.browUp] = 0;
      if (idx.browDown !== undefined) inf[idx.browDown] = 0;
      if (idx.mouthOpen !== undefined) inf[idx.mouthOpen] = 0.0;
    }

    // Keep Jaw strictly locked to restQuat
    if (b.jaw) {
      b.jaw.bone.quaternion.copy(b.jaw.restQuat);
    }
  }
}
