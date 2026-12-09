export const SCENE3D_MODE = 'three';
export const SCENE3D_STEP = 120;
export const SCENE3D_VERSION = 'scene3d-2:three-0.187.0:rapier-0.21.0';
export const scene3dFrameCount = (seconds, fps) => Math.min(Math.floor(60 * fps),
  Math.max(Math.ceil(.2 * fps), Math.round(seconds * fps)));

const fail = (field) => { throw Error(`Invalid 3D scene field: ${field}.`); };
const record = (value, field) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(field);
  return value;
};
const number = (value, fallback, min, max, field) => {
  const n = value ?? fallback;
  if (!Number.isFinite(n) || n < min || n > max) fail(field);
  return n;
};
const vector = (value, fallback, min, max, field) => {
  const v = value ?? fallback;
  if (!Array.isArray(v) || v.length !== 3) fail(field);
  return v.map(n => number(n, undefined, min, max, field));
};
const color = (value, fallback, field) => {
  const c = value ?? fallback;
  if (typeof c !== 'string' || !/^#[\da-f]{6}$/i.test(c)) fail(field);
  return c.toLowerCase();
};
const choice = (value, fallback, allowed, field) => {
  const v = value ?? fallback;
  if (!allowed.includes(v)) fail(field);
  return v;
};
const keys = (value, field, validate) => {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 128) fail(field);
  let previous = -1;
  return value.map(entry => {
    const row = record(entry, field), at = number(row.at, undefined, 0, 60, field);
    if (at <= previous) fail(field + ' times must increase');
    previous = at;
    return { at, ...validate(row) };
  });
};

function animation(value, field) {
  const row = record(value, field);
  const clip = row.clip;
  if (clip !== undefined && clip !== null &&
      !(Number.isInteger(clip) && clip >= 0 && clip < 128) &&
      !(typeof clip === 'string' && clip.trim() && clip.length <= 120)) fail(field + ' clip');
  const start = number(row.start, 0, 0, 3600, field + ' start');
  const end = row.end === undefined ? undefined : number(row.end, undefined, 0, 3600, field + ' end');
  if (end !== undefined && end <= start) fail(field + ' trim range');
  if (row.loop !== undefined && typeof row.loop !== 'boolean') fail(field + ' loop');
  return { ...(clip === undefined ? {} : { clip }), start, ...(end === undefined ? {} : { end }),
    speed: number(row.speed, 1, .05, 8, field + ' speed'), loop: row.loop ?? true };
}

export function scene3dValueAt(source, field, time) {
  let earlierTime = 0, earlier = source[field];
  for (const key of source.keyframes || []) {
    const later = key[field];
    if (later === undefined) continue;
    if (time < key.at) {
      const fraction = (time - earlierTime) / (key.at - earlierTime);
      const t = key.ease === 'smooth' ? fraction * fraction * (3 - 2 * fraction) : fraction;
      return Array.isArray(earlier) ? earlier.map((v, i) => v + (later[i] - v) * t) : earlier + (later - earlier) * t;
    }
    earlierTime = key.at;
    earlier = later;
  }
  return earlier;
}

export function scene3dReviewFrames(scene, frames, fps, times) {
  if (times !== undefined && (!Array.isArray(times) || !times.length || times.length > 4 ||
      times.some(time => !Number.isFinite(time) || time < 0 || time > frames / fps))) {
    throw Error('Choose one to four sample times inside the 3D scene.');
  }
  const midpoint = (frames - 1) / fps / 2;
  const cues = [...(scene.camera.keyframes || []), ...scene.objects.flatMap(obj => obj.controls || obj.keyframes || [])]
    .map(key => key.at).filter(t => t > 0 && t < (frames - 1) / fps);
  cues.sort((a, b) => Math.abs(a - midpoint) - Math.abs(b - midpoint) || a - b);
  const samples = times ?? [0, cues[0] ?? midpoint, (frames - 1) / fps];
  return [...new Set(samples.map(time => Math.min(frames - 1, Math.round(time * fps))))].sort((a, b) => a - b);
}

// Apply small changes by object ID. A draft can still replace its entire scene when structure changes.
export function patchScene3d(base, value) {
  const patch = record(value, 'scene patch');
  if (Object.keys(patch).some(key => !['camera', 'light', 'gravity', 'background', 'objects'].includes(key))) fail('scene patch property');
  const objects = new Map(base.objects.map(obj => [obj.id, obj]));
  if (patch.objects !== undefined) {
    if (!Array.isArray(patch.objects) || patch.objects.length > objects.size) fail('scene patch objects');
    const seen = new Set();
    for (const value of patch.objects) {
      const obj = record(value, 'object patch'), original = objects.get(obj.id);
      if (!original || seen.has(obj.id)) fail('scene patch object id');
      seen.add(obj.id);
      objects.set(obj.id, { ...original, ...obj,
        ...(obj.animation && original.animation ? { animation: { ...original.animation, ...obj.animation } } : {}),
        ...(obj.vehicle && original.vehicle ? { vehicle: { ...original.vehicle, ...obj.vehicle } } : {}) });
    }
  }
  return normalizeScene3d({ ...base, ...patch, objects: [...objects.values()],
    camera: { ...base.camera, ...(patch.camera === undefined ? {} : record(patch.camera, 'camera patch')) },
    light: { ...base.light, ...(patch.light === undefined ? {} : record(patch.light, 'light patch')) } });
}

export function normalizeScene3d(value) {
  const scene = record(value, 'scene');
  if ((scene.version ?? 1) !== 1 || !Array.isArray(scene.objects) || !scene.objects.length || scene.objects.length > 64) fail('version or objects');
  const camera = record(scene.camera ?? {}, 'camera');
  const position = vector(camera.position, [5, 4, 8], -200, 200, 'camera position');
  const target = vector(camera.target, [0, 1, 0], -200, 200, 'camera target');
  if (Math.hypot(position[0] - target[0], position[2] - target[2]) < .01) fail('camera needs a horizontal offset from its target');
  const cameraKeys = keys(camera.keyframes, 'camera keyframes', row => {
    if (row.position === undefined && row.target === undefined && row.fov === undefined) fail('empty camera keyframe');
    return {
      ...(row.position === undefined ? {} : { position: vector(row.position, [], -200, 200, 'camera keyframe position') }),
      ...(row.target === undefined ? {} : { target: vector(row.target, [], -200, 200, 'camera keyframe target') }),
      ...(row.fov === undefined ? {} : { fov: number(row.fov, undefined, 15, 100, 'camera keyframe fov') }),
      ease: choice(row.ease, 'smooth', ['linear', 'smooth'], 'camera keyframe easing'),
    };
  });
  const light = record(scene.light ?? {}, 'light');
  const environment = choice(light.environment, 'none', ['none', 'studio', 'outdoor'], 'light environment');
  if (light.shadows !== undefined && typeof light.shadows !== 'boolean') fail('light shadows');
  const ids = new Set();
  let simulated = 0, cars = 0;
  const objects = scene.objects.map((value, index) => {
    const obj = record(value, 'object'), id = obj.id ?? `object-${index + 1}`;
    if (typeof id !== 'string' || !/^[\w-]{1,60}$/.test(id) || ids.has(id)) fail('object id');
    ids.add(id);
    const shape = choice(obj.shape, 'box', ['box', 'sphere', 'cylinder', 'model', 'car'], id + ' shape');
    const body = choice(obj.body, shape === 'car' ? 'dynamic' : 'none', ['none', 'fixed', 'dynamic'], id + ' body');
    if (shape === 'car' && (body !== 'dynamic' || ++cars > 1)) fail('one dynamic car per scene');
    if (body !== 'none' && ++simulated > 32) fail('maximum 32 physics objects');
    const size = vector(obj.size, shape === 'car' ? [1.8, .6, 3.5] : [1, 1, 1], .01, 100, id + ' size');
    if (shape === 'sphere' && !size.every(n => n === size[0])) fail(id + ' sphere size must be uniform');
    if (shape === 'cylinder' && size[0] !== size[2]) fail(id + ' cylinder diameter must match on X and Z');
    if (shape === 'model' && (typeof obj.model_id !== 'string' || !/^[\w-]{1,100}$/.test(obj.model_id))) fail(id + ' model id');
    const controls = keys(obj.controls, id + ' controls', row => ({
      throttle: number(row.throttle, 0, -1, 1, 'throttle'),
      steer: number(row.steer, 0, -1, 1, 'steer'),
      brake: number(row.brake, 0, 0, 1, 'brake'),
      ...(row.handbrake === undefined ? {} : { handbrake: number(row.handbrake, undefined, 0, 1, 'handbrake') }),
    }));
    const motion = keys(obj.keyframes, id + ' keyframes', row => ({
      ...(row.position === undefined ? {} : { position: vector(row.position, [], -200, 200, 'keyframe position') }),
      ...(row.rotation === undefined ? {} : { rotation: vector(row.rotation, [], -3600, 3600, 'keyframe rotation') }),
    }));
    if ((controls.length && shape !== 'car') || (motion.length && body !== 'none')) fail(id + ' motion');
    if (obj.vehicle !== undefined && shape !== 'car') fail(id + ' vehicle');
    if (obj.animation !== undefined && shape !== 'model') fail(id + ' animation');
    const vehicle = obj.vehicle === undefined ? undefined : record(obj.vehicle, id + ' vehicle');
    if (obj.visible !== undefined && typeof obj.visible !== 'boolean') fail(id + ' visible');
    return { id, shape, body, size, visible: obj.visible ?? true,
      position: vector(obj.position, [0, 0, 0], -200, 200, id + ' position'),
      rotation: vector(obj.rotation, [0, 0, 0], -3600, 3600, id + ' rotation'),
      color: color(obj.color, '#669ae8', id + ' color'),
      roughness: number(obj.roughness, .45, 0, 1, id + ' roughness'),
      metalness: number(obj.metalness, .12, 0, 1, id + ' metalness'),
      bounce: number(obj.bounce, 0, 0, 1, id + ' bounce'),
      friction: number(obj.friction, .7, 0, 2, id + ' friction'),
      mass: number(obj.mass, shape === 'car' ? 900 : 1, .01, 20000, id + ' mass'),
      velocity: vector(obj.velocity, [0, 0, 0], -80, 80, id + ' velocity'),
      ...(shape === 'model' ? { model_id: obj.model_id } : {}),
      ...(obj.animation === undefined ? {} : { animation: animation(obj.animation, id + ' animation') }),
      ...(vehicle ? { vehicle: { frontGrip: number(vehicle.frontGrip, 2, .1, 8, 'front tire grip'),
        rearGrip: number(vehicle.rearGrip, 2, .1, 8, 'rear tire grip') } } : {}),
      ...(motion.length ? { keyframes: motion } : {}),
      ...(controls.length ? { controls } : {}),
    };
  });
  if (camera.follow != null && !objects.some(obj => obj.id === camera.follow && obj.visible)) fail('camera follow object');
  if (scene.background !== undefined && scene.background !== null) color(scene.background, undefined, 'background');
  return { version: 1, background: scene.background?.toLowerCase() ?? null,
    gravity: vector(scene.gravity, [0, -9.81, 0], -40, 40, 'gravity'),
    camera: { position, target, fov: number(camera.fov, 42, 15, 100, 'camera fov'),
      orbit: number(camera.orbit, 0, -720, 720, 'camera orbit'),
      ...(cameraKeys.length ? { keyframes: cameraKeys } : {}), ...(camera.follow == null ? {} : { follow: camera.follow }) },
    light: { color: color(light.color, '#ffffff', 'light color'),
      position: vector(light.position, [4, 8, 5], -100, 100, 'light position'),
      intensity: number(light.intensity, 3, 0, 15, 'light intensity'),
      ambient: number(light.ambient, 1, 0, 5, 'ambient light'),
      ...(environment === 'none' ? {} : { environment }), ...(light.shadows ? { shadows: true } : {}) }, objects };
}

export const sceneModelIds = scene => Array.isArray(scene?.objects)
  ? [...new Set(scene.objects.filter(obj => obj?.shape === 'model' && typeof obj.model_id === 'string').map(obj => obj.model_id))]
  : [];
export const effectiveScene3d = (media, clip) => clip?.graphicDraft?.inputs?.scene ?? media?.graphic?.inputs?.scene;
export function graphicModelRefs(project, scene) {
  return sceneModelIds(scene).map(id => {
    const model = project.media.find(item => item.id === id && item.type === 'model' && !item.missing);
    if (!model?.path) throw Error(`Missing 3D model: ${id}. Relink it in the Graphic inspector.`);
    return { id, path: model.path };
  });
}

export function vehicleWheels([width, height, depth]) {
  const radius = Math.min(width * .23, height * .52, depth * .19);
  const rest = Math.max(.12, radius * .7);
  return [1, -1].flatMap(front => [-1, 1].map(side => ({
    x: side * width * .49, y: 0, z: front * depth * .35, radius, rest, steering: front === 1,
  })));
}
