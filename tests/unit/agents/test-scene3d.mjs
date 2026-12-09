import assert from 'node:assert/strict';
import { normalizeScene3d, patchScene3d, scene3dReviewFrames, scene3dValueAt } from '../../../shared/scene3d.mjs';
import renderer from '../../../electron/graphics/render.cjs';

const scene = normalizeScene3d({
  camera: { position: [1, 3, 7], follow: 'cube', keyframes: [
    { at: 1, position: [5, 3, 7], ease: 'linear' },
    { at: 3, target: [1, 1, 0] },
  ] },
  objects: [{ id: 'cube', shape: 'box', keyframes: [{ at: 1, position: [4, 0, 0] }] }],
});
assert.deepEqual(scene3dValueAt(scene.camera, 'position', .5), [3, 3, 7]);
assert.deepEqual(scene3dValueAt(scene.camera, 'position', 2), [5, 3, 7]);
assert.deepEqual(scene3dReviewFrames(scene, 120, 30), [0, 30, 119]);
assert.deepEqual(scene3dReviewFrames(scene, 120, 30, [3, 0, 3]), [0, 90]);
assert.throws(() => scene3dReviewFrames(scene, 120, 30, [4.01]), /inside/);
assert.throws(() => normalizeScene3d({ ...scene, camera: { ...scene.camera, follow: 'missing' } }), /follow object/);
assert.throws(() => normalizeScene3d({ objects: [{ shape: 'model', model_id: 'a', animation: { start: 2, end: 1 } }] }), /trim range/);
assert.throws(() => normalizeScene3d({ objects: [{ shape: 'car', vehicle: { rearGrip: 0 } }] }), /rear tire grip/);
const patch = patchScene3d(scene, { light: { environment: 'outdoor', shadows: true }, objects: [{ id: 'cube', color: '#abe234' }] });
assert.equal(patch.light.environment, 'outdoor');
assert.equal(patch.camera.follow, 'cube');
assert.deepEqual(patch.objects[0].keyframes, scene.objects[0].keyframes);
assert.throws(() => patchScene3d(scene, { objects: [{ id: 'missing', color: '#ffffff' }] }), /object id/);

const transient = Object.assign(Error('Device lost.'), { retryable: true });
let attempts = 0;
const preview = renderer.createRecoverableGraphic({ renderer: 'three' }, () => {
  const current = ++attempts;
  return { close() {}, async frame(request) { if (current === 1) throw transient; return request; } };
});
const request = { frame: 7 };
assert.equal(await preview.frame(request), request);
assert.equal(attempts, 2);
preview.close();
await assert.rejects(preview.frame(request), /closed/);

let alwaysBroken = 0;
const broken = renderer.createRecoverableGraphic({ renderer: 'three' }, () => {
  alwaysBroken++;
  return { close() {}, async frame() { throw transient; } };
});
await assert.rejects(broken.frame(request), /Device lost/);
assert.equal(alwaysBroken, 2);

let invalidAttempts = 0;
const invalid = renderer.createRecoverableGraphic({ renderer: 'three' }, () => {
  invalidAttempts++;
  return { close() {}, async frame() { throw Error('Invalid asset.'); } };
});
await assert.rejects(invalid.frame(request), /Invalid asset/);
assert.equal(invalidAttempts, 1);
console.log('3D review, keyframes, patches and renderer recovery passed.');
