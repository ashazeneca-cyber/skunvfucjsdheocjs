/**
 * RAPSONYX Weapon Grip Solver & Model-Space Upright Alignment
 * - Hides idle projectile/blast VFX spheres embedded inside weapon GLBs
 * - Reads weapon_grip_sockets_42.json schema (localPosition, localEulerXYZ, localScale, gripFingerCurl)
 * - Normalizes structural axis to +Y (crystal/blade head UP, grip anchored at handle/hilt)
 * - Dynamically solves gripWrapper.quaternion = inv(rightHandWorld) * heroWorld * desiredModelPose
 *   so weapons NEVER render upside-down regardless of Mixamo rest bone roll or hero turntable yaw
 */

import * as THREE from 'three';
import { AssetRegistry } from '../core/AssetRegistry.js';
import { ResourceDisposer } from '../core/ResourceDisposer.js';
import { GraphicsPresetManager } from '../core/GraphicsPresetManager.js';
import { RapsonyxCharacterShader } from '../shaders/RapsonyxCharacterShader.js';

const VFX_NODE_REGEX = /^W_(Blast|ExpShard)/i;
const HEAD_NODE_REGEX = /head|crystal|blade|tip|crown|halo|arc|gem|orb/i;

const _vWorldScale = new THREE.Vector3(1, 1, 1);
const _qHandWorld = new THREE.Quaternion();
const _qHeroWorld = new THREE.Quaternion();
const _qDesiredModel = new THREE.Quaternion();
const _eDesired = new THREE.Euler();
const _boxTmp = new THREE.Box3();
const _boxStruct = new THREE.Box3();
const _sizeTmp = new THREE.Vector3();
const _centerTmp = new THREE.Vector3();

export class WeaponGripSolver {
  constructor() {
    this.gripsConfig = null;
    this.gripWrapper = null;
    this.primaryWeapon = null;
    this.offhandWeapon = null;
    this.orbitalAnchor = null;
    this.orbitalHeroId = null;
    this.activeSocketBone = null;
    this.activeRigController = null;
    this.activeWeaponType = 'staff';
    this.elapsed = 0;
  }

  async loadCalibrations() {
    if (this.gripsConfig) return this.gripsConfig;
    try {
      this.gripsConfig = await AssetRegistry.fetchAssetJson('calib_weapon_grips', { cachePackId: 'pkg_starter' });
    } catch (_) {
      this.gripsConfig = {};
    }
    return this.gripsConfig;
  }

  async attachWeaponForHero(heroMeta, rigController, renderer) {
    this.dispose();
    await this.loadCalibrations();

    this.activeRigController = rigController;
    this.activeWeaponType = heroMeta.weaponType || 'staff';
    const calib = this.gripsConfig?.[heroMeta.id] || this.gripsConfig?.heroes?.[heroMeta.id] || {};
    rigController?.setGripConfig?.(calib);

    const preferRigged = GraphicsPresetManager.activeConfig.id === 'ULTRA' && heroMeta.weaponRiggedPath;
    const path = preferRigged ? heroMeta.weaponRiggedPath : heroMeta.weaponAnimPath;

    let weaponRoot = null;
    try {
      const gltf = await AssetRegistry.loadGLTF(path, renderer, {
        cachePackId: heroMeta.id === 'freya' ? 'pkg_starter' : `hero_${heroMeta.id}`
      });
      weaponRoot = gltf.scene;
    } catch (_) {
      if (preferRigged && heroMeta.weaponAnimPath) {
        try {
          const gltf2 = await AssetRegistry.loadGLTF(heroMeta.weaponAnimPath, renderer);
          weaponRoot = gltf2.scene;
        } catch (__) {
          weaponRoot = null;
        }
      }
    }

    if (!weaponRoot) {
      weaponRoot = this._createStylizedFallbackWeapon(heroMeta.team);
    }

    // Hide baked blast/shard burst spheres so they don't float near grip in idle/lobby
    weaponRoot.traverse((o) => {
      if (VFX_NODE_REGEX.test(o.name || '')) {
        o.visible = false;
      }
    });

    // Apply character rim/cel shading cleanly onto structural weapon meshes
    RapsonyxCharacterShader.applyToHero(weaponRoot, {
      enableOutline: false,
      enableFullCel: GraphicsPresetManager.activeConfig.id !== 'LOW'
    });

    // Special case: Erine uses floating orbital Checkmate Flame Chessboard near right shoulder
    if (heroMeta.id === 'erine') {
      const orbitAnchor = new THREE.Group();
      orbitAnchor.name = 'RAPSONYX_ERINE_ORBIT_SOCKET';
      orbitAnchor.position.set(0.56, 1.56, 0.22);
      this._normalizeIntoWrapper(weaponRoot, 'chakram', 0.65);
      orbitAnchor.add(this.gripWrapper);
      rigController.container.add(orbitAnchor);
      this.primaryWeapon = weaponRoot;
      this.orbitalAnchor = orbitAnchor;
      this.orbitalHeroId = 'erine';
      return;
    }

    const gripWrapper = this._normalizeIntoWrapper(weaponRoot, this.activeWeaponType, calib.localScale ?? 1.0);
    const socketBone = rigController.bones.rightHand || rigController.bones.chest || rigController.container;
    this.activeSocketBone = socketBone;

    socketBone.updateWorldMatrix(true, false);
    if (socketBone.getWorldScale) {
      socketBone.getWorldScale(_vWorldScale);
    } else {
      _vWorldScale.set(1, 1, 1);
    }
    const invScale = 1 / Math.max(0.08, (_vWorldScale.x + _vWorldScale.y + _vWorldScale.z) / 3);
    gripWrapper.scale.setScalar(invScale);

    // Seat grip origin inside hand palm (slight local hand offset)
    gripWrapper.position.set(0.0, 0.055 * invScale, 0.015 * invScale);
    socketBone.add(gripWrapper);

    this.gripWrapper = gripWrapper;
    this.primaryWeapon = weaponRoot;

    // Align immediately to hero model space on attach
    this.alignToHeroModelSpace(rigController);

    // Dual-wield mirror for Daggers & Chakrams when LeftHand exists
    if ((this.activeWeaponType === 'daggers' || this.activeWeaponType === 'chakram') && rigController.bones.leftHand) {
      const offRoot = weaponRoot.clone();
      const offWrap = new THREE.Group();
      offWrap.add(offRoot);
      rigController.bones.leftHand.updateWorldMatrix(true, false);
      rigController.bones.leftHand.getWorldScale(_vWorldScale);
      const lInv = 1 / Math.max(0.08, (_vWorldScale.x + _vWorldScale.y + _vWorldScale.z) / 3);
      offWrap.scale.setScalar(lInv);
      offWrap.position.set(0, 0.05 * lInv, 0.015 * lInv);
      rigController.bones.leftHand.add(offWrap);
      this.offhandWeapon = offWrap;
    }
  }

  _normalizeIntoWrapper(root, weaponType, calibScale = 1.0) {
    const wrapper = new THREE.Group();
    wrapper.name = 'RAPSONYX_WEAPON_GRIP_WRAPPER';

    root.position.set(0, 0, 0);
    root.rotation.set(0, 0, 0);
    root.scale.set(1, 1, 1);
    root.updateMatrixWorld(true);

    // Compute bounds ONLY over visible structural meshes (exclude hidden VFX bursts)
    _boxStruct.makeEmpty();
    root.traverse((obj) => {
      if (obj.isMesh && obj.visible) {
        _boxTmp.setFromObject(obj);
        _boxStruct.union(_boxTmp);
      }
    });
    if (_boxStruct.isEmpty()) {
      _boxStruct.setFromObject(root);
    }

    _boxStruct.getSize(_sizeTmp);
    const maxDim = Math.max(0.12, _sizeTmp.x, _sizeTmp.y, _sizeTmp.z);

    // Align longest principal axis along +Y
    if (_sizeTmp.x >= _sizeTmp.y && _sizeTmp.x >= _sizeTmp.z) {
      root.rotation.z = Math.PI * 0.5;
    } else if (_sizeTmp.z >= _sizeTmp.y && _sizeTmp.z >= _sizeTmp.x) {
      root.rotation.x = -Math.PI * 0.5;
    }
    root.updateMatrixWorld(true);

    // Verify decorative Head/Gem sits in the +Y half; flip if inverted
    let headY = 0;
    let headHits = 0;
    root.traverse((obj) => {
      if (obj.isMesh && obj.visible && HEAD_NODE_REGEX.test(obj.name || '')) {
        _boxTmp.setFromObject(obj);
        _boxTmp.getCenter(_centerTmp);
        headY += _centerTmp.y;
        headHits++;
      }
    });
    _boxStruct.setFromObject(root);
    _boxStruct.getCenter(_centerTmp);
    if (headHits > 0 && headY / headHits < _centerTmp.y - 0.05) {
      root.rotation.z += Math.PI;
      root.updateMatrixWorld(true);
      _boxStruct.setFromObject(root);
    }

    // Normalize overall height cleanly
    const baseLen =
      weaponType === 'staff' || weaponType === 'halberd'
        ? 1.66
        : weaponType === 'bow' || weaponType === 'sword' || weaponType === 'rapier'
        ? 1.14
        : 0.80;
    const targetLen = baseLen * Math.min(1.25, Math.max(0.75, Number(calibScale) || 1.0));

    _boxStruct.getSize(_sizeTmp);
    const axisY = Math.max(0.12, _sizeTmp.y);
    const normScale = targetLen / axisY;
    root.scale.multiplyScalar(normScale);
    root.updateMatrixWorld(true);

    // Measure post-scale bounds and place handle grip right at wrapper (0,0,0)
    _boxStruct.makeEmpty();
    root.traverse((obj) => {
      if (obj.isMesh && obj.visible) {
        _boxTmp.setFromObject(obj);
        _boxStruct.union(_boxTmp);
      }
    });
    if (_boxStruct.isEmpty()) _boxStruct.setFromObject(root);
    _boxStruct.getSize(_sizeTmp);
    _boxStruct.getCenter(_centerTmp);

    const gripFraction = weaponType === 'staff' || weaponType === 'halberd' ? 0.36 : 0.20;
    const gripWorldY = _boxStruct.min.y + _sizeTmp.y * gripFraction;
    root.position.set(-_centerTmp.x, -gripWorldY, -_centerTmp.z);

    wrapper.add(root);
    this.gripWrapper = wrapper;
    return wrapper;
  }

  alignToHeroModelSpace(rigController = this.activeRigController) {
    if (!this.gripWrapper || !this.activeSocketBone || !rigController?.container) return;

    this.activeSocketBone.updateWorldMatrix(true, false);
    this.activeSocketBone.getWorldQuaternion(_qHandWorld);
    rigController.container.getWorldQuaternion(_qHeroWorld);

    // In Hero Model Space (+Y UP, +Z FORWARD, -X RIGHT SIDE):
    // Tilting staff head gently forward (+0.18 X) and slightly outward (+0.12 Z) keeps head crystal clear of shoulder & hair
    if (this.activeWeaponType === 'staff' || this.activeWeaponType === 'halberd') {
      _eDesired.set(0.18, 0.0, 0.12, 'XYZ');
    } else if (this.activeWeaponType === 'bow') {
      _eDesired.set(0.05, 0.15, 0.08, 'XYZ');
    } else {
      _eDesired.set(0.58, 0.0, 0.10, 'XYZ');
    }
    _qDesiredModel.setFromEuler(_eDesired);

    // local = inv(handWorld) * (heroWorld * desiredModel)
    this.gripWrapper.quaternion.copy(_qHandWorld).invert().multiply(_qHeroWorld).multiply(_qDesiredModel);
  }

  _createStylizedFallbackWeapon(teamId) {
    const color = teamId === 'team_love' ? 0xff6bb5 : teamId === 'team_passion' ? 0xffb347 : 0x5ce1ff;
    const g = new THREE.Group();
    const shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.03, 0.035, 1.45, 8),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.7, roughness: 0.25 })
    );
    const gem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.15, 0),
      new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 1.4, roughness: 0.15 })
    );
    gem.name = 'HeadCrystal';
    gem.position.y = 0.76;
    g.add(shaft, gem);
    return g;
  }

  update(dt, rigController = null) {
    this.elapsed += dt;
    if (rigController) {
      this.activeRigController = rigController;
    }
    if (this.orbitalAnchor && this.orbitalHeroId === 'erine') {
      this.orbitalAnchor.position.y = 1.54 + Math.sin(this.elapsed * 2.4) * 0.09;
      this.orbitalAnchor.rotation.y += dt * 1.1;
      this.orbitalAnchor.rotation.z = Math.sin(this.elapsed * 1.5) * 0.12;
      return;
    }
    this.alignToHeroModelSpace(this.activeRigController);
  }

  dispose() {
    if (this.gripWrapper && this.gripWrapper.parent) {
      this.gripWrapper.parent.remove(this.gripWrapper);
      ResourceDisposer.disposeObject3D(this.gripWrapper);
    } else if (this.primaryWeapon && this.primaryWeapon.parent) {
      this.primaryWeapon.parent.remove(this.primaryWeapon);
      ResourceDisposer.disposeObject3D(this.primaryWeapon);
    }
    if (this.offhandWeapon && this.offhandWeapon.parent) {
      this.offhandWeapon.parent.remove(this.offhandWeapon);
      ResourceDisposer.disposeObject3D(this.offhandWeapon);
    }
    if (this.orbitalAnchor && this.orbitalAnchor.parent) {
      this.orbitalAnchor.parent.remove(this.orbitalAnchor);
    }
    this.gripWrapper = null;
    this.primaryWeapon = null;
    this.offhandWeapon = null;
    this.orbitalAnchor = null;
    this.orbitalHeroId = null;
    this.activeSocketBone = null;
  }
}
