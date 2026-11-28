/**
 * RAPSONYX Lobby Stand Snap & Hero Signature Choreography
 * - Rotates stand3d_* 180° around Y so Pivot_Emblem_Float / CaptainCrown frames BEHIND the hero (halo backdrop)
 * - Measures deck surface height from Node_Pijakan_Center / Base_DeckTop so feet sit flush without sinking/floating
 * - Passes hero standStance into CharacterRigController + adds lightweight ground contact shadow disc
 * - Plays gentle orbit ring & floating emblem stand animations cleanly
 */

import * as THREE from 'three';
import { AssetRegistry } from '../core/AssetRegistry.js';
import { ResourceDisposer } from '../core/ResourceDisposer.js';
import { TEAM_CONFIG } from '../config/constants.js';
import { RapsonyxWorldShader } from '../shaders/RapsonyxWorldShader.js';

function createContactShadowTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 8, 64, 64, 60);
  g.addColorStop(0, 'rgba(15, 23, 42, 0.55)');
  g.addColorStop(0.55, 'rgba(15, 23, 42, 0.25)');
  g.addColorStop(1, 'rgba(15, 23, 42, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.needsUpdate = true;
  return tex;
}

export class HeroChoreography {
  constructor(scene) {
    this.scene = scene;
    this.showcaseRoot = new THREE.Group();
    this.showcaseRoot.name = 'RAPSONYX_LOBBY_SHOWCASE';
    this.standNode = null;
    this.standMixer = null;
    this.ringMesh = null;
    this.contactShadowMesh = null;
    this.standCalib = null;
    this.pedestalTopY = 0.45;
    this.elapsed = 0;
    this.turnAngle = 0;
    this.entranceTimer = 0;
    this.fidgetCooldown = 7.5;
    this.fidgetActiveTimer = 0;
  }

  async loadCalibrations() {
    if (this.standCalib) return this.standCalib;
    try {
      this.standCalib = await AssetRegistry.fetchAssetJson('calib_foot_stands', { cachePackId: 'pkg_starter' });
    } catch (_) {
      this.standCalib = {};
    }
    return this.standCalib;
  }

  async mountStandForHero(heroMeta, rigController, renderer) {
    await this.loadCalibrations();
    this.disposeStand();

    if (!this.showcaseRoot.parent) {
      this.scene.add(this.showcaseRoot);
    }

    const teamCfg = TEAM_CONFIG[heroMeta.team] || TEAM_CONFIG.team_dream;
    const calibEntry = this.standCalib?.[heroMeta.id] || this.standCalib?.stands?.[heroMeta.id] || {};
    rigController?.setStandStance?.(calibEntry.standStance || null);

    let standScene = null;
    let standClips = [];
    try {
      const gltf = await AssetRegistry.loadGLTF(heroMeta.standPath, renderer, {
        cachePackId: heroMeta.id === 'freya' ? 'pkg_starter' : `hero_${heroMeta.id}`
      });
      standScene = gltf.scene;
      standClips = gltf.animations || [];
    } catch (_) {
      standScene = null;
    }

    if (standScene) {
      RapsonyxWorldShader.normalizeWorldMaterials(standScene, false);

      // Rotate 180° around Y so Pivot_Emblem_Float / CaptainCrown (+Z) stands BEHIND the hero as a backdrop
      standScene.rotation.y = Math.PI;
      standScene.updateMatrixWorld(true);

      const baseTier = standScene.getObjectByName('Base_Tier1');
      const box = baseTier ? new THREE.Box3().setFromObject(baseTier) : new THREE.Box3().setFromObject(standScene);
      const size = new THREE.Vector3();
      box.getSize(size);
      const horiz = Math.max(0.5, size.x, size.z);
      const scale = 2.85 / horiz;
      standScene.scale.multiplyScalar(scale);
      standScene.updateMatrixWorld(true);

      const box2 = new THREE.Box3().setFromObject(standScene);
      standScene.position.y -= box2.min.y;
      standScene.updateMatrixWorld(true);

      // Resolve exact top surface height of pijakan/deck in world Y
      const deckNode = standScene.getObjectByName('Base_DeckTop');
      const pijakanNode =
        standScene.getObjectByName('Node_Pijakan_Center') ||
        standScene.getObjectByName('Bone_Pijakan_Center');

      if (deckNode) {
        const deckBox = new THREE.Box3().setFromObject(deckNode);
        this.pedestalTopY = deckBox.max.y;
      } else if (pijakanNode) {
        const v = new THREE.Vector3();
        pijakanNode.getWorldPosition(v);
        this.pedestalTopY = v.y;
      } else {
        this.pedestalTopY = 0.45 * scale;
      }

      standScene.traverse((o) => {
        if (o.isMesh) {
          o.receiveShadow = false;
          o.castShadow = false;
        }
      });

      this.standNode = standScene;
      this.showcaseRoot.add(standScene);

      if (standClips.length > 0) {
        this.standMixer = new THREE.AnimationMixer(standScene);
        for (const clip of standClips) {
          this.standMixer.clipAction(clip).play();
        }
      }
    } else {
      const fallbackStand = new THREE.Mesh(
        new THREE.CylinderGeometry(1.35, 1.55, 0.24, 32),
        new THREE.MeshStandardMaterial({ color: 0xe2e8f0, roughness: 0.35, metalness: 0.25 })
      );
      fallbackStand.position.y = 0.12;
      this.pedestalTopY = 0.24;
      this.standNode = fallbackStand;
      this.showcaseRoot.add(fallbackStand);
    }

    // Crisp radial contact shadow disc directly beneath boots on pedestal top
    const shadowMat = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.85
    });
    const shadowGeo = new THREE.PlaneGeometry(1.15, 1.15);
    shadowGeo.rotateX(-Math.PI / 2);
    this.contactShadowMesh = new THREE.Mesh(shadowGeo, shadowMat);
    this.contactShadowMesh.position.set(0, this.pedestalTopY + 0.008, 0);
    this.showcaseRoot.add(this.contactShadowMesh);

    // Illuminated faction aura ring around pedestal base
    const ringGeo = new THREE.RingGeometry(1.40, 1.52, 48);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({
      color: teamCfg.colorInt,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide
    });
    this.ringMesh = new THREE.Mesh(ringGeo, ringMat);
    this.ringMesh.position.y = 0.03;
    this.showcaseRoot.add(this.ringMesh);

    if (rigController) {
      rigController.container.position.set(0, this.pedestalTopY, 0);
      rigController.container.rotation.y = this.turnAngle;
      if (rigController.container.parent !== this.showcaseRoot) {
        this.showcaseRoot.add(rigController.container);
      }
      this.entranceTimer = 0.55;
      this.fidgetCooldown = 7.5;
      this.fidgetActiveTimer = 0;
    }
  }

  rotateTurntable(deltaX) {
    this.turnAngle += deltaX * 0.01;
  }

  triggerTapReaction(rigController, facialDirector, vfxDirector = null) {
    if (rigController) {
      rigController.triggerUpperBodyAction('HAPPY_INTERACT', 1.35);
    }
    if (facialDirector) {
      facialDirector.triggerTapReaction();
    }
    if (vfxDirector && rigController) {
      vfxDirector.spawnSkillCastEffect(rigController.container.position, '#38bdf8', 'HAPPY');
    }
  }

  playSkillPreview(slot, rigController, facialDirector, vfxDirector = null, teamColorHex = '#38bdf8') {
    const map = { s1: 'SKILL_1', s2: 'SKILL_2', ult: 'ULTIMATE' };
    const actionType = map[slot] || 'SKILL_1';
    if (rigController) {
      rigController.triggerUpperBodyAction(actionType, slot === 'ult' ? 1.15 : 0.72);
    }
    if (facialDirector) {
      facialDirector.setExpression('focused', 1.5);
    }
    if (vfxDirector && rigController) {
      const origin = rigController.container.position.clone().add(new THREE.Vector3(0, 1.05, 0));
      const fwd = new THREE.Vector3(Math.sin(this.turnAngle), 0, Math.cos(this.turnAngle));
      if (slot === 'ult') {
        vfxDirector.spawnTrackedSkillInstance({
          origin,
          direction: fwd,
          mode: 'ground_zone',
          radius: 3.4,
          duration: 1.4,
          colorHex: teamColorHex
        });
      } else {
        vfxDirector.spawnTrackedSkillInstance({
          origin,
          direction: fwd,
          mode: 'line',
          speed: 9.5,
          duration: 0.75,
          radius: 0.75,
          colorHex: teamColorHex
        });
      }
    }
  }

  updateShowcase(dt, rigController, facialDirector) {
    this.elapsed += dt;
    if (this.standMixer) {
      this.standMixer.update(dt);
    }
    if (!rigController) return;

    let dropY = 0;
    if (this.entranceTimer > 0) {
      this.entranceTimer = Math.max(0, this.entranceTimer - dt);
      dropY = Math.pow(this.entranceTimer / 0.55, 2) * 0.16;
    }

    this.fidgetCooldown -= dt;
    if (this.fidgetCooldown <= 0) {
      this.fidgetActiveTimer = 2.6;
      this.fidgetCooldown = 8.0 + Math.random() * 5.0;
    }
    const isFidget = this.fidgetActiveTimer > 0;
    if (this.fidgetActiveTimer > 0) this.fidgetActiveTimer = Math.max(0, this.fidgetActiveTimer - dt);

    rigController.container.position.set(0, this.pedestalTopY + dropY, 0);
    rigController.container.rotation.y = THREE.MathUtils.lerp(
      rigController.container.rotation.y,
      this.turnAngle,
      Math.min(1, dt * 10)
    );

    if (this.ringMesh) {
      const pulse = 1 + Math.sin(this.elapsed * 2.2) * 0.03;
      this.ringMesh.scale.set(pulse, 1, pulse);
    }

    rigController.updateAnimation(dt, 0, false, false, false, { isFidget });
    if (facialDirector) {
      facialDirector.update(rigController, dt, { enableLookAt: true, enableRandomMoods: true });
    }
  }

  disposeStand() {
    if (this.standMixer) {
      this.standMixer.stopAllAction();
      this.standMixer = null;
    }
    if (this.standNode) {
      this.showcaseRoot.remove(this.standNode);
      ResourceDisposer.disposeObject3D(this.standNode);
      this.standNode = null;
    }
    if (this.contactShadowMesh) {
      this.showcaseRoot.remove(this.contactShadowMesh);
      ResourceDisposer.disposeObject3D(this.contactShadowMesh);
      this.contactShadowMesh = null;
    }
    if (this.ringMesh) {
      this.showcaseRoot.remove(this.ringMesh);
      ResourceDisposer.disposeObject3D(this.ringMesh);
      this.ringMesh = null;
    }
  }

  dispose() {
    this.disposeStand();
    if (this.showcaseRoot.parent) {
      this.scene.remove(this.showcaseRoot);
    }
  }
}
