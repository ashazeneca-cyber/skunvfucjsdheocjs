/**
 * RAPSONYX World & Scene Mode Manager
 * Orchestrates seamless transitions across:
 * - LOBBY: RAPSONYX Imperial Terrarium + 3-point hero showcase lights
 * - ARENA: Ocean Bridge (2-team), Grand Colosseum (3-team), Sky Sanctuary (3-team), Mist Duel (2-team/Boss)
 * - SANDBOX: 11.11km Open-World (SectorStreamer + SkyIslands) & RAPSONYX Celestial Valley
 */

import * as THREE from 'three';
import { MAP_CATALOG } from '../config/constants.js';
import { AssetRegistry } from '../core/AssetRegistry.js';
import { ResourceDisposer } from '../core/ResourceDisposer.js';
import { AudioDirector } from '../core/AudioDirector.js';
import { GraphicsPresetManager } from '../core/GraphicsPresetManager.js';
import { RapsonyxWorldShader } from '../shaders/RapsonyxWorldShader.js';
import { HybridPhysicsEngine } from './HybridPhysicsEngine.js';
import { RenderDistanceEngine } from './RenderDistanceEngine.js';
import { SectorStreamer11km } from './SectorStreamer11km.js';
import { SkyIslandsLayer } from './SkyIslandsLayer.js';
import { ExploreMobilityManager } from './ExploreMobilityManager.js';

export class WorldModeManager {
  constructor(scene, camera, renderer, lighting) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.lighting = lighting;

    this.physics = new HybridPhysicsEngine(16);
    this.renderDistance = new RenderDistanceEngine(scene, camera);
    this.skyIslands = new SkyIslandsLayer(scene);
    this.sectorStreamer = new SectorStreamer11km(scene, this.physics, lighting);
    this.exploreMobility = new ExploreMobilityManager(scene, this.physics, this.skyIslands);

    this.activeMapId = null;
    this.activeWorldGroup = null;
    this.lobbyHeroSpotLight = null;
    this.lobbyRimSpotLight = null;
    this.waterMeshes = [];
    this.elapsed = 0;
  }

  async loadMap(mapId, onProgress = null) {
    const mapCfg = MAP_CATALOG[mapId] || MAP_CATALOG.lobby_terrarium;
    this.unloadCurrentWorld();
    this.activeMapId = mapCfg.id;

    const presetCfg = GraphicsPresetManager.activeConfig;
    if (mapCfg.id === 'lobby_terrarium') {
      if (this.renderer) {
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1.04;
        this.renderer.shadowMap.enabled = true;
        this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        this.renderer.setClearColor(0x000000, 0);
      }
      this.scene.fog = null;
      this.scene.background = null;
      this.renderDistance.applyTier(presetCfg.renderDistanceTier, this.renderer, this.lighting);
      await this.lighting.applyEnvironmentIBL(mapCfg.iblAlias, 'pmrem');
      this.scene.environmentIntensity = 1.0;
      await this._loadLobby(mapCfg, onProgress);
      return mapCfg;
    }

    if (this.renderer) {
      this.renderer.setClearColor(0x95c8f0, 1);
      this.renderer.shadowMap.enabled = (presetCfg.shadowMapSize || 0) > 0;
    }
    // Synchronize lighting preset + exposure + IBL + render distance
    this.lighting.applyPreset(mapCfg.atmosphere || 'rapsonyx_day', presetCfg);
    this.lighting.applyModeExposure(mapCfg.mode, presetCfg.toneMapping);
    this.renderDistance.applyTier(presetCfg.renderDistanceTier, this.renderer, this.lighting);
    await this.lighting.applyEnvironmentIBL(mapCfg.iblAlias, presetCfg.ibLMode);

    if (mapCfg.id === 'sandbox_open_world') {
      await this._loadOpenWorld11km(mapCfg, onProgress);
    } else if (mapCfg.id === 'sandbox_valley') {
      await this._loadValleySandbox(mapCfg, onProgress);
    } else {
      await this._loadArena(mapCfg, onProgress);
    }

    return mapCfg;
  }

  async _loadLobby(_mapCfg, _onProgress) {
    const group = new THREE.Group();
    group.name = 'RAPSONYX_WORLD_LOBBY';

    // Studio Portrait 3-Point + Hemisphere Lighting (no double exposure)
    this.lighting.ambientLight.intensity = 0;

    this.lighting.hemiLight.color.setHex(0xf6f7ff);
    this.lighting.hemiLight.groundColor.setHex(0x161b28);
    this.lighting.hemiLight.intensity = 0.85;

    // Key Light (front-top 60 deg)
    this.lighting.sunLight.color.setHex(0xfff8f0);
    this.lighting.sunLight.intensity = 1.85;
    this.lighting.sunLight.position.set(0.35, 3.2, 4.2);
    this.lighting.sunLight.target.position.set(0, 0.85, 0);
    this.lighting.sunLight.target.updateMatrixWorld();
    this.lighting.sunLight.castShadow = true;
    if (this.lighting.sunLight.shadow.mapSize.x !== 1024 || this.lighting.sunLight.shadow.mapSize.y !== 1024) {
      this.lighting.sunLight.shadow.mapSize.set(1024, 1024);
      if (this.lighting.sunLight.shadow.map) {
        this.lighting.sunLight.shadow.map.dispose();
        this.lighting.sunLight.shadow.map = null;
      }
    }
    this.lighting.sunLight.shadow.bias = -0.0005;
    this.lighting.sunLight.shadow.normalBias = 0.01;
    const sCam = this.lighting.sunLight.shadow.camera;
    sCam.left = -1.6;
    sCam.right = 1.6;
    sCam.top = 2.4;
    sCam.bottom = -0.4;
    sCam.near = 0.5;
    sCam.far = 12;
    sCam.updateProjectionMatrix();

    // Left & Right Portrait Rim/Fill Lights
    const leftRim = new THREE.DirectionalLight(0xffe8d6, 0.95);
    leftRim.position.set(-4.2, 2.2, 1.0);
    leftRim.castShadow = false;
    group.add(leftRim);

    const rightRim = new THREE.DirectionalLight(0xdce8ff, 0.90);
    rightRim.position.set(4.2, 2.2, 1.0);
    rightRim.castShadow = false;
    group.add(rightRim);

    this.activeWorldGroup = group;
    this.scene.add(group);
  }

  async _loadArena(mapCfg, onProgress) {
    const group = new THREE.Group();
    group.name = `RAPSONYX_ARENA_${mapCfg.id.toUpperCase()}`;

    let root = null;
    try {
      const gltf = await AssetRegistry.loadGLTF(mapCfg.modelAlias, this.renderer, {
        cachePackId: mapCfg.packageId,
        onProgress
      });
      root = gltf.scene;
    } catch (_) {
      if (mapCfg.fallbackModelAlias && mapCfg.fallbackModelAlias !== mapCfg.modelAlias) {
        const gltf = await AssetRegistry.loadGLTF(mapCfg.fallbackModelAlias, this.renderer, {
          cachePackId: mapCfg.packageId,
          onProgress
        });
        root = gltf.scene;
      }
    }

    if (root) {
      RapsonyxWorldShader.normalizeWorldMaterials(root, true);
      root.traverse((obj) => {
        if (obj.isMesh) {
          obj.castShadow = false;
          obj.receiveShadow = true;
        }
      });
      group.add(root);
      this.physics.registerFloorMeshes(root);
      this.physics.loadObstaclesFromMeshGroup(root);
    } else {
      // Deterministic sculpted fallback arena platform matching objective geometry
      const fallbackMat = new THREE.MeshStandardMaterial({ color: 0x30394d, roughness: 0.78, metalness: 0.1 });
      const arenaMesh = mapCfg.width
        ? new THREE.Mesh(new THREE.BoxGeometry(mapCfg.width, 2, mapCfg.depth || 84), fallbackMat)
        : new THREE.Mesh(new THREE.CylinderGeometry(mapCfg.radius || 180, (mapCfg.radius || 180) + 6, 2, 48), fallbackMat);
      arenaMesh.position.y = -1.0;
      arenaMesh.receiveShadow = true;
      group.add(arenaMesh);
    }

    // Load spatial/nav constraints
    if (mapCfg.navAlias) {
      try {
        const navJson = await AssetRegistry.fetchAssetJson(mapCfg.navAlias, { cachePackId: mapCfg.packageId });
        this.physics.loadFromSpatialJson(navJson, mapCfg.id);
      } catch (_) {}
    }

    // Configure perimeter boundaries
    if (mapCfg.width) {
      this.physics.setArenaBounds({
        type: 'rect',
        minX: -mapCfg.width * 0.48,
        maxX: mapCfg.width * 0.48,
        minZ: -(mapCfg.depth || 80) * 0.46,
        maxZ: (mapCfg.depth || 80) * 0.46
      });
    } else if (mapCfg.radius) {
      this.physics.setArenaBounds({ type: 'circle', radius: mapCfg.radius * 0.94 });
    }

    // Stylized Water surrounding Grand Ocean Bridge or Sky Sanctuary
    if (mapCfg.id === 'arena_ocean_bridge' || mapCfg.id === 'arena_sky_sakura') {
      const waterMat = RapsonyxWorldShader.createWaterMaterial({
        sunDir: this.lighting.sunLight.position.clone().normalize(),
        sunColor: this.lighting.sunLight.color.clone()
      });
      const wPlane = new THREE.Mesh(new THREE.PlaneGeometry(2400, 2400, 32, 32), waterMat);
      wPlane.rotation.x = -Math.PI / 2;
      wPlane.position.y = -6.0;
      group.add(wPlane);
      this.waterMeshes.push(wPlane);
    }

    this.activeWorldGroup = group;
    this.scene.add(group);
    AudioDirector.playBgm('bgm_04_arena_base_pulse');
  }

  async _loadOpenWorld11km(mapCfg, onProgress) {
    await this.sectorStreamer.mount(this.renderer);
    await this.skyIslands.load();
    await this.exploreMobility.mountWorldProps(this.renderer, null, { spawnChests: true, spawnSlimes: true });
    if (typeof onProgress === 'function') onProgress(1);
    AudioDirector.playBgm('bgm_08_openworld_breeze');
  }

  async _loadValleySandbox(mapCfg, onProgress) {
    const group = new THREE.Group();
    group.name = 'RAPSONYX_SANDBOX_VALLEY';

    const gltf = await AssetRegistry.loadGLTF(mapCfg.modelAlias, this.renderer, {
      cachePackId: mapCfg.packageId,
      onProgress
    });
    const root = gltf.scene;
    RapsonyxWorldShader.normalizeWorldMaterials(root, true);
    root.traverse((obj) => {
      if (obj.isMesh) {
        obj.castShadow = false;
        obj.receiveShadow = true;
      }
    });
    group.add(root);
    this.physics.registerFloorMeshes(root);
    this.physics.loadObstaclesFromMeshGroup(root);
    this.physics.setArenaBounds({ type: 'circle', radius: 420 });

    this.activeWorldGroup = group;
    this.scene.add(group);
    await this.exploreMobility.mountWorldProps(this.renderer, null, { spawnChests: true, spawnSlimes: true });
    AudioDirector.playBgm('bgm_07_sandbox_meadow');
  }

  update(dt, playerPos = null, heroRotY = 0) {
    this.elapsed += dt;
    this.renderDistance.update(this.camera);

    for (let i = 0; i < this.waterMeshes.length; i++) {
      const m = this.waterMeshes[i].material;
      if (m?.uniforms?.uTime) m.uniforms.uTime.value = this.elapsed;
    }

    if (this.activeMapId === 'sandbox_open_world') {
      this.sectorStreamer.update(dt, playerPos);
      this.skyIslands.update(dt);
      if (playerPos) {
        this.physics.checkOriginShift(playerPos, this.sectorStreamer.group);
      }
    }

    if (this.activeMapId === 'sandbox_open_world' || this.activeMapId === 'sandbox_valley') {
      this.exploreMobility.update(dt, playerPos, heroRotY);
    }

    if (playerPos && this.lighting) {
      this.lighting.updateShadowSnap(
        playerPos,
        GraphicsPresetManager.activeConfig.shadowRadius || 48,
        GraphicsPresetManager.activeConfig.shadowMapSize || 2048
      );
    }
  }

  unloadCurrentWorld() {
    if (this.activeWorldGroup) {
      this.scene.remove(this.activeWorldGroup);
      ResourceDisposer.disposeObject3D(this.activeWorldGroup);
      this.activeWorldGroup = null;
    }
    this.waterMeshes = [];
    this.lobbyHeroSpotLight = null;
    this.lobbyRimSpotLight = null;
    this.sectorStreamer.dispose();
    this.skyIslands.dispose();
    this.exploreMobility.dispose();
    this.renderDistance.clearRegistrations();
    this.physics.clear();
  }
}
