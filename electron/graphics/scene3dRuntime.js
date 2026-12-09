import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { SCENE3D_STEP, scene3dValueAt, vehicleWheels } from '../../shared/scene3d.mjs';

const radians = n => n * Math.PI / 180;
const vector = v => new THREE.Vector3(...v);
const mix = (a, b, t) => a + (b - a) * t;
const lostDevice = () => Object.assign(Error('The 3D graphics device was lost. Retry the render.'), { retryable: true });

function modelPose(model, clips, obj) {
  const settings = obj.animation;
  if (settings?.clip === null) return;
  const clip = typeof settings?.clip === 'string' ? clips.find(item => item.name === settings.clip) : clips[settings?.clip ?? 0];
  if (!clip) {
    if (settings?.clip !== undefined) throw Error(`Animation "${settings.clip}" was not found on ${obj.id}.`);
    return;
  }
  const start = settings?.start ?? 0, end = settings?.end ?? clip.duration;
  if (start > clip.duration || end > clip.duration + .001) throw Error(`Animation trim exceeds ${obj.id}'s clip duration.`);
  const length = Math.max(0, Math.min(end, clip.duration) - start);
  const mixer = new THREE.AnimationMixer(model);
  const action = mixer.clipAction(clip).play();
  action.paused = true;
  return {
    apply(time) {
      const elapsed = time * (settings?.speed ?? 1);
      action.time = start + (settings?.loop !== false && length ? elapsed % length : Math.min(elapsed, length));
      mixer.update(0);
    },
    dispose() { mixer.stopAllAction(); mixer.uncacheRoot(model); },
  };
}

function environmentTexture(renderer, kind) {
  const generator = new THREE.PMREMGenerator(renderer);
  try {
    if (kind === 'studio') {
      const studio = new RoomEnvironment();
      try { return generator.fromScene(studio, .06); } finally { studio.dispose(); }
    }
    const canvas = new OffscreenCanvas(256, 128), ctx = canvas.getContext('2d');
    const sky = ctx.createLinearGradient(0, 0, 0, 128);
    sky.addColorStop(0, '#477abe'); sky.addColorStop(.49, '#c3dcf1');
    sky.addColorStop(.52, '#b0a293'); sky.addColorStop(1, '#535765');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, 256, 128);
    const sun = ctx.createRadialGradient(108, 34, 1, 108, 34, 24);
    sun.addColorStop(0, '#fff8e2'); sun.addColorStop(1, 'rgba(255,233,181,0)');
    ctx.fillStyle = sun; ctx.fillRect(84, 10, 48, 48);
    const source = new THREE.CanvasTexture(canvas);
    source.colorSpace = THREE.SRGBColorSpace;
    source.mapping = THREE.EquirectangularReflectionMapping;
    try { return generator.fromEquirectangular(source); } finally { source.dispose(); }
  } finally { generator.dispose(); }
}

function shape(obj, models, disposable) {
  const holder = new THREE.Group(), wheels = [];
  if (obj.shape === 'model') {
    const gltf = models.get(obj.model_id);
    if (!gltf) throw Error(`The 3D model for ${obj.id} is unavailable.`);
    const model = clone(gltf.scene);
    const bounds = new THREE.Box3().setFromObject(model), size = bounds.getSize(new THREE.Vector3());
    const scale = Math.min(...obj.size.map((limit, axis) => limit / Math.max(size.getComponent(axis), .001)));
    if (!Number.isFinite(scale) || bounds.isEmpty()) throw Error('The GLB has no visible geometry.');
    const centered = new THREE.Group();
    centered.add(model);
    centered.position.copy(bounds.getCenter(new THREE.Vector3()).multiplyScalar(-1));
    holder.add(centered);
    holder.scale.setScalar(scale);
    const pose = modelPose(model, gltf.animations, obj);
    if (pose) disposable.push(pose);
    return { holder, wheels, pose };
  }
  const material = new THREE.MeshStandardMaterial({ color: obj.color, roughness: obj.roughness, metalness: obj.metalness });
  disposable.push(material);
  const mesh = (geometry, material) => {
    disposable.push(geometry);
    const part = new THREE.Mesh(geometry, material);
    holder.add(part);
    return part;
  };
  const [x, y, z] = obj.size;
  if (obj.shape === 'sphere') mesh(new THREE.SphereGeometry(x / 2, 48, 32), material);
  else if (obj.shape === 'cylinder') mesh(new THREE.CylinderGeometry(x / 2, x / 2, y, 40), material);
  else {
    mesh(new THREE.BoxGeometry(x, y, z), material);
    if (obj.shape === 'car') {
      const cabin = new THREE.MeshStandardMaterial({ color: '#263b4d', roughness: .19, metalness: .24 });
      const tires = new THREE.MeshStandardMaterial({ color: '#20252b', roughness: .85 });
      const hub = new THREE.MeshStandardMaterial({ color: '#b6c5d4', roughness: .35, metalness: .5 });
      disposable.push(cabin, tires, hub);
      mesh(new THREE.BoxGeometry(x * .79, y * .82, z * .5), cabin).position.set(0, y * .9, -.12 * z);
      for (const wheel of vehicleWheels(obj.size)) {
        const tread = new THREE.CylinderGeometry(wheel.radius, wheel.radius, x * .13, 28);
        const rim = new THREE.CylinderGeometry(wheel.radius * .54, wheel.radius * .54, x * .138, 6);
        tread.rotateZ(Math.PI / 2);
        rim.rotateZ(Math.PI / 2);
        const pivot = new THREE.Group(), tire = new THREE.Mesh(tread, tires);
        tire.add(new THREE.Mesh(rim, hub));
        pivot.add(tire);
        holder.add(pivot);
        disposable.push(tread, rim);
        wheels.push({ ...wheel, pivot, tire });
      }
    }
  }
  return { holder, wheels };
}

async function main() {
  const job = await window.graphicsHost.job(), host = window.graphicsHost;
  const { token } = job;
  try {
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: true }); }
    catch (error) {
      throw Object.assign(Error('Could not start WebGL for the 3D graphic.'), { cause: error, retryable: true });
    }
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    const canvas = new OffscreenCanvas(job.width, job.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const loader = new GLTFLoader();
    const models = new Map(await Promise.all(job.models.map(async model => [model.id,
      await loader.parseAsync(model.bytes.buffer.slice(model.bytes.byteOffset, model.bytes.byteOffset + model.bytes.byteLength), '')])));
    const world = new THREE.Scene(), camera = new THREE.PerspectiveCamera(42, 1, .02, 1000);
    const disposable = [];
    const pos = new THREE.Vector3(), other = new THREE.Vector3();
    const rot = new THREE.Quaternion(), otherRot = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0);
    const initial = new THREE.Vector3(), lampOffset = new THREE.Vector3();
    let objects = [], previous = '', width, height, frames = job.frames, trajectory = job.trajectory;
    let lamp, environment, environmentKind;

    function draw(scene, frame, side) {
      if (renderer.getContext().isContextLost()) throw lostDevice();
      const start = performance.now(), key = JSON.stringify(scene);
      if (previous !== key) {
        world.clear();
        for (const resource of disposable.splice(0)) resource.dispose();
        const kind = scene.light.environment;
        if (environmentKind !== kind) {
          environment?.dispose();
          environment = kind ? environmentTexture(renderer, kind) : null;
          environmentKind = kind;
        }
        world.environment = environment?.texture ?? null;
        world.environmentIntensity = .65;
        renderer.toneMapping = kind ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
        lamp = new THREE.DirectionalLight(scene.light.color, scene.light.intensity);
        lampOffset.fromArray(scene.light.position);
        lamp.position.copy(lampOffset);
        renderer.shadowMap.enabled = lamp.castShadow = !!scene.light.shadows;
        if (lamp.castShadow) {
          if (lampOffset.lengthSq() < .001) lampOffset.set(4, 8, 5);
          lamp.shadow.mapSize.set(1024, 1024);
          lamp.shadow.normalBias = .018;
          lamp.shadow.bias = -.0002;
          disposable.push(lamp.shadow);
        }
        world.add(lamp, lamp.target, new THREE.HemisphereLight('#ffffff', '#6d7b9d', scene.light.ambient));
        const fill = new THREE.DirectionalLight('#b8d4ff', scene.light.ambient * .45);
        fill.position.set(-4, 2, -5);
        world.add(fill);
        objects = scene.objects.filter(obj => obj.visible).map(obj => {
          const entry = shape(obj, models, disposable);
          world.add(entry.holder);
          if (lamp.castShadow) entry.holder.traverse(node => {
            if (node.isMesh) node.castShadow = node.receiveShadow = true;
          });
          return { ...entry, obj };
        });
        previous = key;
      }
      const factor = Math.min(1, side / Math.max(job.width, job.height));
      const w = Math.max(1, Math.round(job.width * factor)), h = Math.max(1, Math.round(job.height * factor));
      if (width !== w || height !== h) {
        width = canvas.width = w;
        height = canvas.height = h;
        renderer.setSize(w, h, false);
      }
      renderer.setClearColor(scene.background || 0, scene.background ? 1 : 0);
      const time = frame / job.fps, exactTick = Math.min(trajectory?.ticks ?? 0, time * SCENE3D_STEP);
      const tick = Math.floor(exactTick), next = Math.min(trajectory?.ticks ?? 0, tick + 1), t = exactTick - tick;
      for (const { obj, holder, wheels, pose } of objects) {
        const index = trajectory?.ids.indexOf(obj.id) ?? -1;
        if (index >= 0) {
          const { ids, poses } = trajectory;
          const a = (tick * ids.length + index) * 7, b = (next * ids.length + index) * 7;
          holder.position.copy(pos.fromArray(poses, a).lerp(other.fromArray(poses, b), t));
          holder.quaternion.copy(rot.fromArray(poses, a + 3).slerp(otherRot.fromArray(poses, b + 3), t));
          wheels.forEach((wheel, i) => {
            const w0 = (tick * 4 + i) * 3, w1 = (next * 4 + i) * 3;
            const state = trajectory.wheels;
            wheel.pivot.position.set(wheel.x, wheel.y - mix(state[w0], state[w1], t), wheel.z);
            wheel.pivot.rotation.y = mix(state[w0 + 2], state[w1 + 2], t);
            wheel.tire.rotation.x = mix(state[w0 + 1], state[w1 + 1], t);
          });
        } else {
          holder.position.set(...scene3dValueAt(obj, 'position', time));
          holder.rotation.set(...scene3dValueAt(obj, 'rotation', time).map(radians));
        }
        pose?.apply(time);
      }
      camera.aspect = job.width / job.height;
      camera.fov = scene3dValueAt(scene.camera, 'fov', time);
      const target = vector(scene3dValueAt(scene.camera, 'target', time));
      const angle = radians(scene.camera.orbit) * frame / Math.max(1, frames - 1);
      camera.position.copy(vector(scene3dValueAt(scene.camera, 'position', time)).sub(target).applyAxisAngle(up, angle).add(target));
      const tracked = objects.find(entry => entry.obj.id === scene.camera.follow);
      if (tracked) {
        const index = trajectory?.ids.indexOf(tracked.obj.id) ?? -1;
        if (index >= 0) initial.fromArray(trajectory.poses, index * 7);
        else initial.fromArray(scene3dValueAt(tracked.obj, 'position', 0));
        const movement = other.copy(tracked.holder.position).sub(initial);
        target.add(movement); camera.position.add(movement);
      }
      if (camera.position.distanceToSquared(target) < .0001) camera.position.z += .1;
      camera.lookAt(target);
      camera.updateProjectionMatrix();
      if (lamp.castShadow) {
        lamp.target.position.copy(target);
        lamp.position.copy(target).add(lampOffset);
        const span = Math.min(120, Math.max(8, camera.position.distanceTo(target) * .85));
        const shadowCamera = lamp.shadow.camera;
        Object.assign(shadowCamera, { left: -span, right: span, top: span, bottom: -span, far: lampOffset.length() + span * 2 });
        shadowCamera.updateProjectionMatrix();
      }
      renderer.render(world, camera);
      if (renderer.getContext().isContextLost()) throw lostDevice();
      // Canvas copies the just-rendered WebGL pixels into top-left, straight-alpha sRGB.
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(renderer.domElement, 0, 0);
      return performance.now() - start;
    }

    function projectedBounds() {
      const bounds = new THREE.Box3(), corner = new THREE.Vector3(), view = new THREE.Vector3();
      return objects.map(({ obj, holder }) => {
        bounds.setFromObject(holder, true);
        const left = [], vertical = [];
        let behind = false;
        if (bounds.isEmpty()) return { id: obj.id, empty: true };
        for (const x of [bounds.min.x, bounds.max.x]) for (const y of [bounds.min.y, bounds.max.y]) for (const z of [bounds.min.z, bounds.max.z]) {
          corner.set(x, y, z);
          if (view.copy(corner).applyMatrix4(camera.matrixWorldInverse).z >= -camera.near) { behind = true; continue; }
          corner.project(camera);
          left.push((corner.x + 1) / 2); vertical.push((1 - corner.y) / 2);
        }
        if (!left.length) return { id: obj.id, behind: true };
        return { id: obj.id, behind, x0: Math.min(...left), x1: Math.max(...left), y0: Math.min(...vertical), y1: Math.max(...vertical) };
      });
    }

    if (job.live) {
      host.onLiveRequest(async req => {
        try {
          frames = req.frames;
          if (Object.hasOwn(req, 'trajectory')) trajectory = req.trajectory;
          const render_ms = draw(req.inputs.scene, req.frame, req.side);
          const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
          await host.liveResult(token, req.index, { bytes, render_ms, width, height, ...(req.diagnostics ? { bounds: projectedBounds() } : {}) });
        } catch (error) { await host.liveResult(token, req.index, { error: error.message, retryable: error.retryable === true }); }
      });
      await host.liveReady(token, null);
      return;
    }
    for (let frame = 0; frame < frames; frame++) {
      draw(job.inputs.scene, frame, Infinity);
      await host.frame(token, frame, new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer));
    }
    renderer.dispose();
    await host.done(token);
  } catch (error) {
    if (job.live) await host.liveReady(token, error.message, error.retryable === true);
    else await host.done(token, error.message);
  }
}
main();
