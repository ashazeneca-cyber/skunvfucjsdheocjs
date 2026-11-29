/**
 * RAPSONYX Main Engine Bootstrap & Fixed-Timestep 60Hz Orchestrator
 * Strictly pure RAPSONYX branding, zero voice-over, Pre-Entry Gatekeeper enforced.
 */

import * as THREE from 'three';
import { MAP_CATALOG, PHYSICS_CONSTANTS, TEAM_CONFIG } from './config/constants.js';
import { AssetRegistry } from './core/AssetRegistry.js';
import { ResourceDisposer } from './core/ResourceDisposer.js';
import { ViewportDisplayManager, toggleFullscreenMode } from './core/ViewportDisplayManager.js';
import { GraphicsPresetManager } from './core/GraphicsPresetManager.js';
import { InputManager } from './core/InputManager.js';
import { AudioDirector } from './core/AudioDirector.js';
import { SceneDirector } from './core/SceneDirector.js';
import { GameStore } from './core/GameStore.js';
import { ProfileManager } from './core/ProfileManager.js';
import { RankSystem } from './combat/RankSystem.js';
import { RapsonyxLighting } from './shaders/RapsonyxLighting.js';
import { PostProcessingPipeline } from './shaders/PostProcessingPipeline.js';
import { RapsonyxCharacterShader } from './shaders/RapsonyxCharacterShader.js';
import { WebGPU_TSL_Adapter } from './shaders/WebGPU_TSL_Adapter.js';
import { WorldModeManager } from './world/WorldModeManager.js';
import { getHeroById, isHeroCoreCached } from './character/Roster42Directory.js';
import { CharacterRigController } from './character/CharacterRigController.js';
import { FootIKSolver } from './character/FootIKSolver.js';
import { FacialAnimationDirector } from './character/FacialAnimationDirector.js';
import { WeaponGripSolver } from './character/WeaponGripSolver.js';
import { HeroChoreography } from './character/HeroChoreography.js';
import { LobbyEmotePlayer } from './character/LobbyEmotePlayer.js';
import { LocomotionController } from './character/LocomotionController.js';
import { SkillVfxDirector } from './combat/SkillVfxDirector.js';
import { WarModeController } from './combat/WarModeController.js';
import { OnlineSyncClient } from './net/OnlineSyncClient.js';
import { SplashIntroUI } from './ui/SplashIntroUI.js';
import { LoadingScreenUI } from './ui/LoadingScreenUI.js';
import { DownloadManagerModal } from './ui/DownloadManagerModal.js';
import { SettingsModalUI } from './ui/SettingsModalUI.js';
import { ProfileModalUI } from './ui/ProfileModalUI.js';
import { LobbyShowcaseUI } from './ui/LobbyShowcaseUI.js';
import { MatchLoadingScreenUI } from './ui/MatchLoadingScreenUI.js';
import { InGameHudUI } from './ui/InGameHudUI.js';

const _camWorldDir = new THREE.Vector3();

class RapsonyxGameApp {
  constructor() {
    this.canvas = document.getElementById('rapsonyx-webgl-canvas');
    this.backdropLayerEl = document.getElementById('lobby-backdrop-layer');
    this.portraitOverlayEl = document.getElementById('portrait-guard-overlay');
    this.portraitEnterBtn = document.getElementById('btn-portrait-fullscreen');

    this.mode = 'GATE'; // 'GATE' | 'LOBBY' | 'PLAYING'
    this.activeHeroId = 'christy';
    this.activeMapId = 'lobby_terrarium';
    this.lobbyCamDist = 4.35;
    this.isHalfBodyLobby = false;
    this.halfBodyRoot = null;
    this.halfBodyYaw = 0;
    this.targetHalfBodyYaw = 0;
    this.halfBodyBoxInfo = null;
    this.halfBodyCamConfig = {
      camX: 0,
      camY: 1.08,
      lookAtY: 0.69,
      baseCamZ: 2.58,
      camZ: 2.58,
      fov: 32,
      targetX: -0.35,
      offscreenX: -2.2
    };
    this.entranceState = {
      phase: 'IDLE',
      phaseStartMs: 0,
      delaySec: 0.4,
      slideDurationSec: 1.2,
      startX: -2.2,
      targetX: -0.35,
      token: 0
    };
    this.cursorNormX = 0;
    this.cursorNormY = 0;
    this.smoothCursorX = 0;
    this.smoothCursorY = 0;
    this._lastBackdropTx = '';
    this.lastRenderStamp = 0;
    this.fixedAccumulator = 0;
    this.lastFrameTime = performance.now();
    this._rafRunning = false;
    this._rafId = null;
    this._boundFrameTick = (t) => {
      if (!this._rafRunning) return;
      this._frameLoop(t);
    };
  }

  async boot({ skipGate = false } = {}) {
    // 0. Bind Pre-Entry Screen only when booted standalone
    let gateBootPromise = Promise.resolve();
    if (!skipGate) {
      const splash = new SplashIntroUI();
      this.loadingScreen = new LoadingScreenUI(() => this.enterLobby(), {
        onUserGestureUnlock: () => this.emotePlayer?.unlockAudioGesture?.()
      });
      gateBootPromise = splash.playAndPrefetch().then((bootMedia) => this.loadingScreen.start(bootMedia));
    }

    RankSystem.loadData().catch(() => {});
    WebGPU_TSL_Adapter.probeCapabilities()
      .then((caps) => GameStore.setState({ gpuCapabilities: caps }))
      .catch(() => {});

    // 1. Auto-detect GPU & device profile on first run
    try {
      if (!localStorage.getItem('rapsonyx_settings')) {
        await GraphicsPresetManager.autoDetectDeviceProfile();
      } else {
        GraphicsPresetManager.applyActiveConfig();
      }
    } catch (err) {
      console.warn('[RAPSONYX] Profile auto-detect fallback:', err);
      GraphicsPresetManager.applyActiveConfig();
    }

    // 2. Initialize Three.js WebGL2 Engine (alpha transparent in Lobby for latarlobby.jpg backdrop)
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      alpha: true,
      antialias: GraphicsPresetManager.activeConfig.id !== 'LOW',
      powerPreference: 'high-performance',
      stencil: false
    });
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.shadowMap.enabled = GraphicsPresetManager.activeConfig.shadows !== 'blob';
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NeutralToneMapping;

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.halfBodyCamConfig.fov, window.innerWidth / Math.max(1, window.innerHeight), 0.15, 2500);
    this.camera.position.set(this.halfBodyCamConfig.camX, this.halfBodyCamConfig.camY, this.halfBodyCamConfig.camZ);

    AssetRegistry.initLoaders(this.renderer);
    GraphicsPresetManager.attachRenderer(this.renderer);

    window.__RAPSONYX_PERF__ = () => ({
      memory: this.renderer?.info?.memory || null,
      render: this.renderer?.info?.render || null,
      triangles: this.renderer?.info?.render?.triangles || 0,
      fps: GraphicsPresetManager.fps,
      avgFrameMs: Math.round(GraphicsPresetManager.avgFrameMs * 10) / 10,
      pixelRatio: this.renderer?.getPixelRatio?.(),
      preset: GraphicsPresetManager.activeConfig.id,
      rafLoops: this._rafRunning ? 1 : 0,
      fov: this.camera ? Number(this.camera.fov.toFixed(2)) : null,
      camY: this.camera ? Number(this.camera.position.y.toFixed(3)) : null,
      lookAtY: this.isHalfBodyLobby ? this.halfBodyCamConfig.lookAtY : null,
      camZ: this.camera ? Number(this.camera.position.z.toFixed(3)) : null,
      halfBodyMode: this.isHalfBodyLobby,
      halfBodyBox: this.halfBodyBoxInfo,
      halfBodyX: this.halfBodyRoot ? Number(this.halfBodyRoot.position.x.toFixed(3)) : null,
      halfBodyVisible: Boolean(this.halfBodyRoot?.visible),
      entrancePhase: this.entranceState.phase,
      lobbyStage: window.__RAPSONYX_LOBBY_STAGE__ || null,
      backdropVisible: this.backdropLayerEl ? !this.backdropLayerEl.classList.contains('hidden') : false,
      emote: this.emotePlayer?.getState?.() || null,
      morphDebug: this.emotePlayer?.getMorphDebug?.() || null,
      usedJSHeapMB: performance?.memory?.usedJSHeapSize
        ? Math.round(performance.memory.usedJSHeapSize / 1048576)
        : null
    });

    this.lighting = new RapsonyxLighting(this.scene, this.renderer);
    this.postfx = new PostProcessingPipeline(this.renderer, this.scene, this.camera);
    this.worldManager = new WorldModeManager(this.scene, this.camera, this.renderer, this.lighting);

    this.rigController = new CharacterRigController();
    this.footIK = new FootIKSolver();
    this.facial = new FacialAnimationDirector();
    this.weaponSolver = new WeaponGripSolver();
    this.choreography = new HeroChoreography(this.scene);
    this.emotePlayer = new LobbyEmotePlayer();
    this.locomotion = new LocomotionController(this.rigController, this.footIK, this.facial, this.weaponSolver);
    this.locomotion.attachCanvas(this.canvas);
    this.vfxDirector = new SkillVfxDirector(this.scene, this.renderer);
    this.warController = new WarModeController(this.scene, this.renderer, this.vfxDirector, this.lighting);
    this.netClient = new OnlineSyncClient();
    this.input = new InputManager(this.canvas);

    this.netClient.onRoomEvent = (evt) => {
      if (evt?.type === 'bot_backfill') {
        this.inGameHud?.showBanner('Rekan bot mengisi formasi arena!', 2.8);
      }
    };
    this.vfxDirector.onSkillCoordUpdate = (inst) => {
      if (this.mode === 'PLAYING' && this.netClient.connected) {
        this.netClient.sendSkillCoord(inst);
      }
    };

    // 3. Configure Responsive Viewport, Portrait Guard & Adaptive Graphics
    ViewportDisplayManager.init({
      onStateChange: (state) => {
        if (this.portraitOverlayEl) {
          this.portraitOverlayEl.classList.toggle('hidden', !state.isPortrait);
        }
        this._resizeRenderer();
      }
    });
    if (this.portraitEnterBtn) {
      this.portraitEnterBtn.addEventListener('click', () => toggleFullscreenMode());
    }
    this._resizeRenderer();

    // 4. Bind Combat & World Events
    this.warController.onEventBanner = (txt) => this.inGameHud?.showBanner(txt, 3.2);
    this.warController.onMatchFinish = (res) => {
      const rankResult = ProfileManager.recordMatchResult({
        won: Boolean(res.isVictory),
        ...(res.playerStats || {})
      });
      this.inGameHud?.showMatchResult({ ...res, rankResult });
    };

    // 5. Initialize UI Layer
    this.downloadManager = new DownloadManagerModal(() => this.lobbyUi?.renderRoster());
    this.downloadManager.init();

    this.settingsUi = new SettingsModalUI({
      onOpenDownloadManager: () => this.downloadManager.open(),
      onGraphicsChanged: () => this._applyGraphicsChanges()
    });
    this.settingsUi.init();

    this.profileUi = new ProfileModalUI({
      onProfileUpdated: () => this.lobbyUi?.refreshProfileChip()
    });
    this.profileUi.init();

    this.lobbyUi = new LobbyShowcaseUI({
      onSelectHeroReady: (heroId) => this.mountLobbyHero(heroId, { useEntrance: false }),
      onLaunchMatchOrWorld: (cfg) => this.launchGameplay(cfg),
      onAtmosphereChanged: (presetId) => this._applyLobbyAtmosphere(presetId),
      onOpenDownloadManager: () => this.downloadManager.open(),
      onOpenSettings: () => this.settingsUi.open(),
      onOpenProfile: (tab, heroId) => this.profileUi.open(tab, heroId),
      onTurntableDrag: (dx) => {
        if (this.isHalfBodyLobby) {
          // Constrain horizontal turn strictly to -22 deg .. +22 deg (-0.384 .. +0.384 rad)
          this.targetHalfBodyYaw = THREE.MathUtils.clamp(this.targetHalfBodyYaw + dx * 0.0055, -0.384, 0.384);
        } else {
          this.choreography.rotateTurntable(dx);
        }
      },
      onTurntableZoom: (deltaY) => {
        if (this.isHalfBodyLobby) return;
        this.lobbyCamDist = THREE.MathUtils.clamp((this.lobbyCamDist || 4.35) + deltaY * 0.004, 2.6, 6.8);
      },
      onHeroTap: () => {
        if (this.isHalfBodyLobby) {
          if (this.entranceState.phase === 'DONE' || this.entranceState.phase === 'IDLE') {
            this.emotePlayer?.handleTap?.();
          }
        } else {
          this.choreography.triggerTapReaction(this.rigController, this.facial, this.vfxDirector);
          AudioDirector.playSfx('sfx_countdown_tick', { volume: 0.45 });
        }
      },
      onToggleEmote: () => {
        if (this.isHalfBodyLobby) {
          if (this.entranceState.phase === 'WAIT_BEAT') return;
          this.emotePlayer?.toggleEmoteIdle?.();
        }
      }
    });
    this.lobbyUi.init();

    this.emotePlayer.onStateChange((st) => {
      const loading = this.entranceState.phase === 'LOADING' || this.entranceState.phase === 'WAIT_BEAT';
      this.lobbyUi?.setEmoteState?.({
        active: st.mode === 'EMOTE',
        loading
      });
    });

    window.addEventListener('pointermove', (e) => {
      if (this.mode !== 'LOBBY' || e.pointerType === 'touch') return;
      const nx = ((e.clientX / Math.max(1, window.innerWidth)) - 0.5) * 2;
      const ny = -((e.clientY / Math.max(1, window.innerHeight)) - 0.5) * 2;
      this.cursorNormX = nx;
      this.cursorNormY = ny;
      this.emotePlayer?.setGazeTarget?.(nx, ny, { isTouch: false });
    }, { passive: true });

    this.vsUi = new MatchLoadingScreenUI();

    this.inGameHud = new InGameHudUI({
      onBasicAttack: (mode) => this._playerBasicAttack(mode),
      onSkillCast: (slot) => this._playerCastSkill(slot),
      onSpellCast: () => this._playerCastSpell(),
      onJump: () => this.locomotion.triggerJumpBuffer(this.worldManager.exploreMobility),
      onDash: () => this.locomotion.triggerDash(),
      onMountToggle: () => this.worldManager.exploreMobility.toggleMount(),
      onCameraToggle: () => {
        const mode = this.locomotion.toggleCameraMode();
        this.inGameHud?.showBanner(`Kamera: ${mode === 'tactical' ? 'Taktis MOBA' : 'Aksi Orbit'}`, 1.8);
      },
      onBuyItem: (itemId) => {
        const res = this.warController.buyItemForUnit(this.warController.playerUnit, itemId);
        if (res.ok && this.warController.playerUnit) {
          this.inGameHud.renderShop(this.warController.playerUnit.gold);
        }
        return res;
      },
      onReturnLobby: () => this.enterLobby(),
      onOpenSettings: () => this.settingsUi.open(),
      onJoystickInput: (x, z) => this.input.setTouchMove(x, z)
    });
    this.inGameHud.init();

    // Bind Keyboard/Gamepad Combat Actions
    this.input.onAction('attack', () => this._playerBasicAttack('auto'));
    this.input.onAction('skill1', () => this._playerCastSkill(1));
    this.input.onAction('skill2', () => this._playerCastSkill(2));
    this.input.onAction('skill3', () => this._playerCastSkill(3));
    this.input.onAction('spell', () => this._playerCastSpell());
    this.input.onAction('jump', () => {
      if (this.mode === 'PLAYING') this.locomotion.triggerJumpBuffer(this.worldManager.exploreMobility);
    });
    this.input.onAction('dash', () => {
      if (this.mode === 'PLAYING') this.locomotion.triggerDash();
    });
    this.input.onAction('mount', () => {
      if (this.mode === 'PLAYING') this.worldManager.exploreMobility.toggleMount();
    });

    // Global audio unlock, mobile/desktop tap gaze tracking & delayed emote OGG sync
    window.addEventListener('pointerdown', (e) => {
      AudioDirector.unlock();
      if (this.mode === 'LOBBY' && this.isHalfBodyLobby) {
        const nx = ((e.clientX / Math.max(1, window.innerWidth)) - 0.5) * 2;
        const ny = -((e.clientY / Math.max(1, window.innerHeight)) - 0.5) * 2;
        this.cursorNormX = nx;
        this.cursorNormY = ny;
        this.emotePlayer?.setGazeTarget?.(nx, ny, { isTouch: e.pointerType === 'touch' });
        this.emotePlayer?.syncAudioOnUserGesture?.();
      }
    }, { passive: true });

    window.addEventListener('touchstart', (e) => {
      if (this.mode !== 'LOBBY' || !this.isHalfBodyLobby) return;
      const t = e.touches?.[0];
      if (!t) return;
      const nx = ((t.clientX / Math.max(1, window.innerWidth)) - 0.5) * 2;
      const ny = -((t.clientY / Math.max(1, window.innerHeight)) - 0.5) * 2;
      this.cursorNormX = nx;
      this.cursorNormY = ny;
      this.emotePlayer?.setGazeTarget?.(nx, ny, { isTouch: true });
    }, { passive: true });

    // 6. Await Strict Pre-Entry Gatekeeper completion
    await gateBootPromise;

    // Start single guarded frame loop
    this._startRenderLoop();
  }

  _startRenderLoop() {
    if (this._rafRunning) return;
    this._rafRunning = true;
    this.lastFrameTime = performance.now();
    this._rafId = requestAnimationFrame(this._boundFrameTick);
  }

  _applyHalfBodyCamera(w = window.innerWidth, h = Math.max(1, window.innerHeight)) {
    if (!this.camera) return;
    const cfg = this.halfBodyCamConfig;
    const aspect = w / Math.max(1, h);
    const effectiveCamZ = aspect < 1.35 ? cfg.baseCamZ * (1.35 / Math.max(0.85, aspect)) : cfg.baseCamZ;
    cfg.camZ = Number(effectiveCamZ.toFixed(3));
    this.camera.aspect = aspect;
    // Lock vertical FOV strictly constant in Half-Body Lobby (anti-zoom on F11 / Mobile fullscreen)
    this.camera.fov = cfg.fov;
    this.camera.updateProjectionMatrix();
    this.camera.position.set(
      cfg.camX + this.smoothCursorX * 0.045,
      cfg.camY + this.smoothCursorY * 0.018,
      effectiveCamZ
    );
    this.camera.lookAt(cfg.camX, cfg.lookAtY, 0);

    if (this.halfBodyBoxInfo) {
      const pitchRad = Math.atan2(cfg.camY - cfg.lookAtY, effectiveCamZ);
      const halfFovRad = THREE.MathUtils.degToRad(cfg.fov * 0.5);
      this.halfBodyBoxInfo.viewportBottomY = Number((cfg.camY - effectiveCamZ * Math.tan(pitchRad + halfFovRad)).toFixed(3));
      this.halfBodyBoxInfo.viewportTopY = Number((cfg.camY + effectiveCamZ * Math.tan(halfFovRad - pitchRad)).toFixed(3));
      this.halfBodyBoxInfo.fov = cfg.fov;
      this.halfBodyBoxInfo.camZ = cfg.camZ;
    }
  }

  _resizeRenderer() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    if (this.mode === 'LOBBY') {
      GraphicsPresetManager.setLobbyLiteMode(true);
      this.renderer.setPixelRatio(1);
      this.renderer.setSize(w, h, false);
      this.renderer.shadowMap.enabled = false;
      if (this.isHalfBodyLobby) {
        this._applyHalfBodyCamera(w, h);
      } else {
        this.camera.aspect = w / h;
        this.camera.fov = ViewportDisplayManager.getAdaptiveFov(42);
        this.camera.updateProjectionMatrix();
      }
    } else {
      GraphicsPresetManager.setLobbyLiteMode(false);
      const scale = GraphicsPresetManager.activeConfig.renderScale || 1.0;
      const isLite = GraphicsPresetManager.activeConfig.id === 'LOW' || GraphicsPresetManager.settings.batterySaver;
      const maxDpr = isLite ? 1.0 : GraphicsPresetManager.activeConfig.id === 'ULTRA' ? 1.5 : 1.25;
      const dpr = Math.max(0.65, Math.min(window.devicePixelRatio || 1, maxDpr) * Math.min(scale, 1.15));

      this.renderer.setPixelRatio(dpr);
      this.renderer.setSize(w, h, false);
      this.renderer.shadowMap.enabled = this.mode === 'PLAYING' && GraphicsPresetManager.activeConfig.shadows !== 'blob';
      this.camera.aspect = w / h;
      this.camera.fov = ViewportDisplayManager.getAdaptiveFov(58);
      this.camera.updateProjectionMatrix();
    }

    if (this.postfx) {
      this.postfx.configure({
        width: w,
        height: h,
        enableBloom: this.mode === 'LOBBY' ? false : GraphicsPresetManager.activeConfig.bloom
      });
    }
  }

  _applyGraphicsChanges() {
    const cfg = GraphicsPresetManager.activeConfig;
    this.renderer.shadowMap.enabled = this.mode === 'PLAYING' && cfg.shadows !== 'blob';
    this.worldManager.renderDistance.applyTier(cfg.renderDistanceTier, this.renderer, this.lighting);
    this.footIK.enabled = Boolean(cfg.footIK);
    if (this.rigController.visualRoot) {
      RapsonyxCharacterShader.setOutlineVisible(this.rigController.visualRoot, cfg.outline);
    }
    this._resizeRenderer();
  }

  _applyLobbyAtmosphere(presetId) {
    if (this.mode !== 'LOBBY') {
      this.lighting.applyPreset(presetId, GraphicsPresetManager.activeConfig);
      return;
    }
    if (this.backdropLayerEl) {
      const filters = {
        rapsonyx_morning: 'brightness(1.04) saturate(1.06)',
        rapsonyx_day: 'none',
        rapsonyx_mist: 'brightness(0.96) saturate(0.88)',
        rapsonyx_sunset: 'brightness(0.95) sepia(0.18) saturate(1.15)',
        rapsonyx_night: 'brightness(0.55) hue-rotate(15deg) saturate(0.85)'
      };
      this.backdropLayerEl.style.filter = filters[presetId] || 'none';
    }
    this.scene.background = null;
    this.scene.fog = null;
  }

  _disposeHalfBodyHero({ bumpToken = true } = {}) {
    if (bumpToken) {
      this.entranceState.token++;
    }
    this.entranceState.phase = 'IDLE';
    this.entranceState.phaseStartMs = 0;

    if (this.emotePlayer) {
      this.emotePlayer.stopEmote({ fadeOutSec: 0 });
      this.emotePlayer.detach();
    }
    if (this.halfBodyRoot) {
      if (this.halfBodyRoot.parent) {
        this.halfBodyRoot.parent.remove(this.halfBodyRoot);
      }
      ResourceDisposer.disposeObject3D(this.halfBodyRoot);
      this.halfBodyRoot = null;
    }
    this.halfBodyBoxInfo = null;
  }

  async enterLobby() {
    const entranceToken = ++this.entranceState.token;
    this.mode = 'LOBBY';
    window.__RAPSONYX_LOBBY_RENDERED__ = false;
    window.__RAPSONYX_LOBBY_STAGE__ = 'PHASE_0_EMPTY';

    // Phase 0: Clear prior hero and show clean empty Lobby UI + sunny garden backdrop immediately
    this._disposeHalfBodyHero({ bumpToken: false });
    this.isHalfBodyLobby = true;
    SceneDirector.goTo('lobby');
    this.netClient.disconnect();
    this.warController.dispose();
    this.vfxDirector.dispose();
    this.inGameHud.hide();
    this.vsUi.hide();

    this.lobbyUi.show();
    this.lobbyUi.setEmoteState({ active: false, loading: true });

    GraphicsPresetManager.setLobbyLiteMode(true);
    this.renderer.setPixelRatio(1);
    this.renderer.shadowMap.enabled = false;
    this._applyHalfBodyCamera();

    // Hydrate garden backdrop from cached blob if available in IDB
    AssetRegistry.getBlobUrl('lobby_bg_garden', 'image/jpeg')
      .then((blobUrl) => {
        if (blobUrl && this.backdropLayerEl) {
          this.backdropLayerEl.style.backgroundImage = `url("${blobUrl}")`;
        }
      })
      .catch(() => {});

    this.lobbyUi.setOnlineStatus('Online: Menghubungi Server...', false);
    this.netClient.pingBackendHealth().then((health) => {
      if (health.ok) {
        this.lobbyUi.setOnlineStatus(`Online • ${health.latencyMs}ms`, true);
      } else {
        this.lobbyUi.setOnlineStatus('Mode Bot Lokal', false);
      }
    });

    this.activeMapId = 'lobby_terrarium';
    this.lobbyCamDist = 4.35;
    await this.worldManager.loadMap('lobby_terrarium');
    if (entranceToken !== this.entranceState.token || this.mode !== 'LOBBY') return;

    await this.mountLobbyHero(this.activeHeroId || 'christy', {
      useEntrance: true,
      expectedToken: entranceToken
    });
    if (entranceToken !== this.entranceState.token || this.mode !== 'LOBBY') return;

    this._resizeRenderer();
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch (_) {}

    window.__RAPSONYX_LOBBY_RENDERED__ = true;
  }

  async mountLobbyHero(heroId, { useEntrance = false, expectedToken = null } = {}) {
    this.activeHeroId = heroId;
    const heroMeta = getHeroById(heroId);
    const teamCfg = TEAM_CONFIG[heroMeta.team] || TEAM_CONFIG.team_passion;
    const token = expectedToken ?? ++this.entranceState.token;

    // Cleanly release prior Lobby model / stand / emote without bumping external entrance token
    this._disposeHalfBodyHero({ bumpToken: false });
    this.weaponSolver.dispose();
    this.choreography.dispose();
    if (this.rigController.container.parent) {
      this.rigController.container.parent.remove(this.rigController.container);
    }
    this.rigController.dispose();

    if (heroId === 'christy') {
      this.isHalfBodyLobby = true;
      this.halfBodyYaw = 0;
      this.targetHalfBodyYaw = 0;
      this.entranceState.phase = useEntrance ? 'LOADING' : 'DONE';
      this.lobbyUi?.setEmoteState?.({ active: false, loading: useEntrance });

      const [gltf] = await Promise.all([
        AssetRegistry.loadGLTF('hero_christy_halfbody', this.renderer, {
          cachePackId: 'starter_pack',
          maxTextureSize: 1024
        }),
        this.emotePlayer.loaded
          ? Promise.resolve(true)
          : this.emotePlayer.loadEmote('lobby_emote_intro_bin', 'lobby_emote_intro_ogg').catch((err) => {
              console.warn('[RAPSONYX] Emote load warning:', err?.message || err);
              return false;
            })
      ]);

      if (token !== this.entranceState.token || this.mode !== 'LOBBY') return;

      const model = gltf.scene;
      this.emotePlayer.optimizeHalfBodyRig(model);
      model.position.set(0, 0, 0);
      model.rotation.set(0, 0, 0);
      model.scale.set(1, 1, 1);
      model.updateMatrixWorld(true);

      // Measure bounds directly from core skeleton bones first (handles GLTFLoader colon sanitization)
      let rawHeight = 0;
      let minY = 0;
      let centerX = 0;
      let centerZ = 0;
      const hipsBone =
        model.getObjectByName('mixamorig:Hips') ||
        model.getObjectByName('mixamorigHips') ||
        model.getObjectByName('Hips');
      const headTop =
        model.getObjectByName('mixamorig:HeadTop_End') ||
        model.getObjectByName('mixamorigHeadTop_End') ||
        model.getObjectByName('mixamorig:Head') ||
        model.getObjectByName('mixamorigHead') ||
        model.getObjectByName('Head');
      if (hipsBone && headTop) {
        const vp1 = new THREE.Vector3();
        const vp2 = new THREE.Vector3();
        hipsBone.getWorldPosition(vp1);
        headTop.getWorldPosition(vp2);
        minY = vp1.y - 0.20;
        rawHeight = Math.max(0.6, (vp2.y + 0.05) - minY);
        centerX = vp1.x;
        centerZ = vp1.z;
      } else {
        const box = new THREE.Box3().setFromObject(model);
        const size = new THREE.Vector3();
        box.getSize(size);
        rawHeight = size.y || 1.5;
        minY = box.min.y || 0;
        centerX = (box.min.x + box.max.x) * 0.5 || 0;
        centerZ = (box.min.z + box.max.z) * 0.5 || 0;
      }

      const targetHeight = 1.28;
      const scaleFactor = targetHeight / Math.max(0.2, rawHeight);
      model.scale.multiplyScalar(scaleFactor);
      model.position.set(-centerX * scaleFactor, -minY * scaleFactor, -centerZ * scaleFactor);
      model.updateMatrixWorld(true);

      model.traverse((obj) => {
        if (obj.isMesh) {
          obj.frustumCulled = false;
          obj.castShadow = false;
          obj.receiveShadow = false;
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (const m of mats) {
            if (!m) continue;
            if (m.map) m.map.colorSpace = THREE.SRGBColorSpace;
            if (m.emissiveMap) m.emissiveMap.colorSpace = THREE.SRGBColorSpace;
            if (m.normalMap) m.normalMap.colorSpace = THREE.NoColorSpace;
            if (m.roughnessMap) m.roughnessMap.colorSpace = THREE.NoColorSpace;
            if (m.metalnessMap) m.metalnessMap.colorSpace = THREE.NoColorSpace;
            if (typeof m.metalness === 'number') m.metalness = Math.min(m.metalness, 0.10);
            if (typeof m.roughness === 'number') m.roughness = Math.max(m.roughness, 0.68);
          }
        }
      });

      const { targetX, offscreenX } = this.halfBodyCamConfig;
      const root = new THREE.Group();
      root.name = 'RAPSONYX_CHRISTY_HALFBODY_ROOT';
      root.position.set(useEntrance ? offscreenX : targetX, 0, 0);
      root.visible = !useEntrance;
      root.add(model);
      this.halfBodyRoot = root;
      this.scene.add(root);

      this.halfBodyBoxInfo = {
        rawHeight: Number(rawHeight.toFixed(3)),
        minY: 0,
        maxY: targetHeight,
        targetX,
        viewportBottomY: 0,
        viewportTopY: 0,
        fov: this.halfBodyCamConfig.fov,
        camZ: this.halfBodyCamConfig.camZ
      };
      this._applyHalfBodyCamera();

      this.emotePlayer.attach(model, null);
      this.emotePlayer.update(0.05, 0);

      try {
        await this.renderer.compileAsync(this.scene, this.camera);
      } catch (_) {}

      if (token !== this.entranceState.token || this.mode !== 'LOBBY') return;

      if (useEntrance) {
        // Phase 1 complete: model & bones 100% compiled; wait ~0.4s natural beat before slide-in
        this.entranceState.phase = 'WAIT_BEAT';
        this.entranceState.phaseStartMs = performance.now();
        window.__RAPSONYX_LOBBY_STAGE__ = 'PHASE_1_READY';
      } else {
        this.entranceState.phase = 'DONE';
        window.__RAPSONYX_LOBBY_STAGE__ = 'IDLE_MANIS';
        this.lobbyUi?.setEmoteState?.({ active: false, loading: false });
      }
      return;
    }

    // Full-body On-Demand Showcase Hero (over latarlobby.jpg, zero dark altar)
    this.isHalfBodyLobby = false;
    const gltf = await AssetRegistry.loadGLTF(heroMeta.heroGlbPath, this.renderer, {
      cachePackId: `hero_${heroId}`
    });

    this.rigController.mountFromGLTF(gltf, {
      teamColorHex: teamCfg.colorHex,
      enableOutline: GraphicsPresetManager.activeConfig.outline,
      enableFullCel: GraphicsPresetManager.activeConfig.id !== 'LOW',
      cloneScene: false
    });

    await this.facial.initConfig();
    this.facial.attachHero(this.rigController.visualRoot);
    await this.weaponSolver.attachWeaponForHero(heroMeta, this.rigController, this.renderer);
    this.choreography.showcaseRoot.add(this.rigController.container);
    if (!this.choreography.showcaseRoot.parent) {
      this.scene.add(this.choreography.showcaseRoot);
    }
    this.rigController.container.position.set(0, 0, 0);

    this.camera.fov = ViewportDisplayManager.getAdaptiveFov(42);
    this.camera.updateProjectionMatrix();
    this.camera.position.set(0.15, 1.52, this.lobbyCamDist);
    this.camera.lookAt(0, 1.15, 0);
    AudioDirector.playBgm('bgm_01_lobby_pad');

    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch (_) {}
  }

  async launchGameplay({ heroId, mapId, squadMode, spellId, emblemId, roomCode = '' }) {
    this.activeHeroId = heroId;
    this.activeMapId = mapId;
    const mapCfg = MAP_CATALOG[mapId] || MAP_CATALOG.arena_colosseum;

    this.lobbyUi.hide();
    this._disposeHalfBodyHero();
    this.isHalfBodyLobby = false;
    GraphicsPresetManager.setLobbyLiteMode(false);
    if (this.backdropLayerEl) this.backdropLayerEl.style.filter = 'none';
    SceneDirector.goTo('match_loading');
    this.choreography.dispose();

    // Prepare Hero + War Combatants preview before VS screen
    const playerMeta = getHeroById(heroId);
    this.vsUi.show({ mapId, playerTeam: playerMeta.team, combatants: [{ heroId, team: playerMeta.team, isPlayer: true }] });
    this.vsUi.setProgress(15, `Mengunduh peta ${mapCfg.name}...`);

    await this.worldManager.loadMap(mapId, (pct) => {
      this.vsUi.setProgress(15 + pct * 42, `Memuat arena ${mapCfg.name}...`);
    });

    if (!isHeroCoreCached(heroId)) {
      this.vsUi.setProgress(60, `Mengunduh model tempur full-body ${playerMeta.name}...`);
      const coreFiles = [playerMeta.heroGlbPath, playerMeta.weaponAnimPath, playerMeta.heroJsonPath].filter(Boolean);
      for (let i = 0; i < coreFiles.length; i++) {
        await AssetRegistry.fetchAssetArrayBuffer(coreFiles[i], {
          saveToCache: true,
          packId: `hero_${heroId}`
        }).catch(() => {});
        this.vsUi.setProgress(60 + ((i + 1) / coreFiles.length) * 16, `Mengunduh ${playerMeta.name}...`);
      }
    }

    this.vsUi.setProgress(78, 'Merakit rig karakter & Foot IK...');
    await this.mountHeroForGameplay(heroMeta);

    let activeSpellIcon = 'assets/ui/backdrops/ui_rapsodi/spells/spell_flicker.webp';
    if (mapCfg.mode === 'ARENA') {
      this.vsUi.setProgress(88, 'Menyiapkan Menara, Shield Barrier & Bot AI...');
      const pUnit = await this.warController.startMatch({
        mapId,
        playerHeroId: heroId,
        squadMode,
        selectedSpellId: spellId,
        selectedEmblemId: emblemId,
        physics: this.worldManager.physics
      });
      if (pUnit) {
        this.locomotion.teleportTo(pUnit.spawnPos.x, pUnit.spawnPos.z, this.worldManager.physics);
        activeSpellIcon = pUnit.spell.icon;
      }
      // Refresh VS cards with full multi-team bots
      this.vsUi.show({ mapId, playerTeam: playerMeta.team, combatants: this.warController.combatants });
      this.netClient.connect({ mapId, heroId, squadMode, roomCode }).catch(() => {});
    } else {
      ProfileManager.recordExplorerVisit();
      this.locomotion.teleportTo(0, 0, this.worldManager.physics);
    }

    this.vsUi.setProgress(100, 'SIAP TEMPUR!');
    this.mode = 'PLAYING';
    this._resizeRenderer();
    try {
      await this.renderer.compileAsync(this.scene, this.camera);
    } catch (_) {}

    window.setTimeout(() => {
      this.vsUi.hide();
      SceneDirector.goTo(mapCfg.mode === 'ARENA' ? 'war' : 'sandbox');
      this.inGameHud.show({ mapId, heroId, spellIcon: activeSpellIcon });
      this.inGameHud.showBanner(mapCfg.name, 3.0);
    }, 650);
  }

  async mountHeroForGameplay(heroMeta) {
    const teamCfg = TEAM_CONFIG[heroMeta.team] || TEAM_CONFIG.team_dream;
    this.weaponSolver.dispose();
    this.rigController.dispose();

    const gltf = await AssetRegistry.loadGLTF(heroMeta.heroGlbPath, this.renderer);
    this.rigController.mountFromGLTF(gltf, {
      teamColorHex: teamCfg.colorHex,
      enableOutline: GraphicsPresetManager.activeConfig.outline,
      enableFullCel: GraphicsPresetManager.activeConfig.id !== 'LOW',
      cloneScene: false
    });
    this.facial.attachHero(this.rigController.visualRoot);
    await this.weaponSolver.attachWeaponForHero(heroMeta, this.rigController, this.renderer);
    this.scene.add(this.rigController.container);
  }

  _playerBasicAttack(mode = 'auto') {
    if (this.mode !== 'PLAYING') return;
    this.locomotion.triggerCombatSwing();
    if (this.warController.playerUnit) {
      this.warController.performBasicAttack(this.warController.playerUnit, null, mode);
    } else {
      this.vfxDirector.spawnRingBurst(this.locomotion.position, 0x5ce1ff, 2.4, 0.28);
    }
  }

  _playerCastSkill(slot) {
    if (this.mode !== 'PLAYING') return;
    this.locomotion.triggerCombatSwing();
    if (this.warController.playerUnit) {
      this.warController.castSkill(this.warController.playerUnit, slot);
    } else {
      this.vfxDirector.castHeroSkill3D({
        heroMeta: getHeroById(this.activeHeroId),
        slotIndex: slot,
        originPos: this.locomotion.position,
        forwardYaw: this.locomotion.facingYaw
      });
    }
  }

  _playerCastSpell() {
    if (this.mode !== 'PLAYING' || !this.warController.playerUnit) return;
    this.warController.castBattleSpell(this.warController.playerUnit, this.locomotion, this.worldManager.physics);
  }

  _frameLoop(now) {
    // Pause 3D rendering gracefully while mobile screen is locked in Portrait guard
    if (ViewportDisplayManager.renderPaused || document.hidden) {
      this.lastFrameTime = now;
      if (this._rafRunning) this._rafId = requestAnimationFrame(this._boundFrameTick);
      return;
    }

    const budgetMs = GraphicsPresetManager.getFrameBudgetMs();
    if (budgetMs > 18 && this.lastRenderStamp && now - this.lastRenderStamp < budgetMs * 0.92) {
      if (this._rafRunning) this._rafId = requestAnimationFrame(this._boundFrameTick);
      return;
    }
    this.lastRenderStamp = now;

    const rawDt = (now - this.lastFrameTime) / 1000;
    this.lastFrameTime = now;
    const frameMs = Math.max(0.1, rawDt * 1000);
    const dt = Math.min(PHYSICS_CONSTANTS.MAX_FRAME_DT, Math.max(0.001, rawDt));

    GraphicsPresetManager.recordFrame(frameMs, now);

    if (this.mode === 'LOBBY') {
      if (this.isHalfBodyLobby) {
        const { camX, camY, lookAtY, camZ } = this.halfBodyCamConfig;
        this.smoothCursorX = THREE.MathUtils.lerp(this.smoothCursorX, this.cursorNormX, Math.min(1, dt * 6));
        this.smoothCursorY = THREE.MathUtils.lerp(this.smoothCursorY, this.cursorNormY, Math.min(1, dt * 6));
        this.camera.position.set(
          camX + this.smoothCursorX * 0.045,
          camY + this.smoothCursorY * 0.018,
          camZ
        );
        this.camera.lookAt(camX, lookAtY, 0);

        if (this.backdropLayerEl) {
          const tx = `${(-this.smoothCursorX * 7).toFixed(1)}px,${(this.smoothCursorY * 4).toFixed(1)}px`;
          if (tx !== this._lastBackdropTx) {
            this._lastBackdropTx = tx;
            this.backdropLayerEl.style.transform = `translate3d(${tx},0) scale(1.03)`;
          }
        }

        if (this.halfBodyRoot) {
          const st = this.entranceState;
          if (st.phase === 'WAIT_BEAT') {
            if ((now - st.phaseStartMs) / 1000 >= st.delaySec) {
              st.phase = 'SLIDE_IN';
              st.phaseStartMs = now;
              this.halfBodyRoot.visible = true;
              this.halfBodyRoot.position.x = st.startX;
              window.__RAPSONYX_LOBBY_STAGE__ = 'PHASE_2_ENTRANCE';
              this.emotePlayer?.playEmote({ fadeInSec: 1.8 });
              this.lobbyUi?.setEmoteState?.({ active: true, loading: false });
            }
          } else if (st.phase === 'SLIDE_IN') {
            const elapsedSlide = (now - st.phaseStartMs) / 1000;
            const u = Math.min(1, elapsedSlide / Math.max(0.05, st.slideDurationSec));
            const eased = 1 - Math.pow(1 - u, 3);
            this.halfBodyRoot.position.x = THREE.MathUtils.lerp(st.startX, st.targetX, eased);
            if (u >= 1) {
              st.phase = 'DONE';
              this.halfBodyRoot.position.x = st.targetX;
              window.__RAPSONYX_LOBBY_STAGE__ = 'PHASE_2_ACTIVE';
            }
          }

          const prevYaw = this.halfBodyYaw;
          this.halfBodyYaw = THREE.MathUtils.lerp(this.halfBodyYaw, this.targetHalfBodyYaw, Math.min(1, dt * 10));
          const dragVelY = (this.halfBodyYaw - prevYaw) / Math.max(0.001, dt);
          this.halfBodyRoot.rotation.y = this.halfBodyYaw;
          this.emotePlayer?.update(dt, dragVelY);
        }
      } else {
        this.camera.position.z = THREE.MathUtils.lerp(
          this.camera.position.z,
          this.lobbyCamDist || 4.35,
          Math.min(1, dt * 8)
        );
        this.choreography.updateShowcase(dt, this.rigController, this.facial);
        this.weaponSolver.update(dt, this.rigController);
        this.worldManager.update(dt, null);
        this.vfxDirector.update(dt, this.camera, null);
      }
    } else if (this.mode === 'PLAYING') {
      if (this.vfxDirector.consumeHitstop(dt)) {
        this.postfx.render();
        if (this._rafRunning) this._rafId = requestAnimationFrame(this._boundFrameTick);
        return;
      }

      // Fixed 60Hz deterministic simulation accumulator
      this.fixedAccumulator += dt;
      const moveVec = this.input.sampleMovement(dt);
      const isSprinting = this.input.isSprinting();
      const baseSpd = this.warController.playerUnit?.spd || 6.4;

      while (this.fixedAccumulator >= PHYSICS_CONSTANTS.FIXED_DT) {
        const fdt = PHYSICS_CONSTANTS.FIXED_DT;
        this.locomotion.stepPhysics(fdt, {
          inputMove: moveVec,
          isSprinting,
          baseMoveSpeed: baseSpd,
          physics: this.worldManager.physics,
          skyIslands: this.worldManager.skyIslands,
          exploreMobility: this.worldManager.exploreMobility
        });

        if (this.warController.playerUnit) {
          const pUnit = this.warController.playerUnit;
          pUnit.position.copy(this.locomotion.position);
          pUnit.facingYaw = this.locomotion.facingYaw;
          if (!pUnit.alive && this.rigController.container.visible) {
            this.rigController.container.visible = false;
          } else if (pUnit.alive && !this.rigController.container.visible) {
            this.rigController.container.visible = true;
            this.locomotion.position.copy(pUnit.spawnPos);
          }
          this.warController.update(fdt, this.worldManager.physics);
        }
        this.fixedAccumulator -= fdt;
      }

      const lookDelta = this.input.consumeCameraDelta();
      this.locomotion.updateCamera(this.camera, dt, lookDelta, this.worldManager.physics);
      this.worldManager.update(dt, this.locomotion.position, this.locomotion.facingYaw);

      const rightHandPos = this.rigController.getSocketWorldPosition('rightHand');
      this.weaponSolver.update(dt, this.rigController);
      const activeTeamHex = (TEAM_CONFIG[getHeroById(this.activeHeroId).team] || TEAM_CONFIG.team_dream).colorHex;
      this.vfxDirector.updateWeaponRibbon(rightHandPos, this.locomotion.combatSwingTimer > 0, activeTeamHex);
      this.vfxDirector.update(dt, this.camera, this.worldManager.physics);

      this.netClient.sendPlayerTransform(dt, this.locomotion.position, this.locomotion.facingYaw);
      AudioDirector.updateListener(
        this.camera.position,
        this.camera.getWorldDirection(_camWorldDir),
        this.camera.up
      );

      this.inGameHud.update(dt, {
        warController: this.warController.playerUnit ? this.warController : null,
        playerUnit: this.warController.playerUnit,
        playerPos: this.locomotion.position,
        mapId: this.activeMapId
      });
    }

    if (this.mode === 'LOBBY') {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.postfx.render();
    }
    if (this._rafRunning) this._rafId = requestAnimationFrame(this._boundFrameTick);
  }
}

export function unlockLobbyEmoteAudio() {
  window.__RAPSONYX_APP__?.emotePlayer?.unlockAudioGesture?.();
}

export async function bootAndEnterLobby() {
  if (window.__RAPSONYX_APP__) {
    await window.__RAPSONYX_APP__.enterLobby();
    return window.__RAPSONYX_APP__;
  }
  const app = new RapsonyxGameApp();
  window.__RAPSONYX_APP__ = app;
  await app.boot({ skipGate: true });
  await app.enterLobby();
  return app;
}

if (!window.__RAPSONYX_BOOT_MANAGED__) {
  const startStandalone = () => {
    const app = new RapsonyxGameApp();
    window.__RAPSONYX_APP__ = app;
    app.boot().catch((err) => {
      console.error('[RAPSONYX] Boot error:', err);
    });
  };
  if (document.readyState === 'loading') {
    window.addEventListener('DOMContentLoaded', startStandalone, { once: true });
  } else {
    startStandalone();
  }
}
