const { parentPort, workerData } = require('node:worker_threads');
const RAPIER = require('@dimforge/rapier3d-deterministic-compat');
const { SCENE3D_STEP, vehicleWheels } = require('../../shared/scene3d.mjs');
const D = Math.PI / 360;
const xyz = ([x, y, z]) => ({ x, y, z });

function rotation([x, y, z]) {
  const a = Math.sin(x * D), b = Math.sin(y * D), c = Math.sin(z * D);
  const d = Math.cos(x * D), e = Math.cos(y * D), f = Math.cos(z * D);
  return { x: a * e * f + d * b * c, y: d * b * f - a * e * c, z: d * e * c + a * b * f, w: d * e * f - a * b * c };
}

async function bake({ objects, gravity, ticks }) {
  await RAPIER.init();
  const world = new RAPIER.World(xyz(gravity));
  world.timestep = 1 / SCENE3D_STEP;
  try {
    const entries = objects.map(obj => {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(...obj.position).setRotation(rotation(obj.rotation)).setLinvel(...obj.velocity).setCcdEnabled(true));
      return { obj, body };
    });
    for (const { obj, body } of entries) if (obj.body === 'fixed') body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
    let car;
    for (const entry of entries) {
      const { obj, body } = entry;
      const [x, y, z] = obj.size.map(n => n / 2);
      const collider = obj.shape === 'sphere' ? RAPIER.ColliderDesc.ball(x)
        : obj.shape === 'cylinder' ? RAPIER.ColliderDesc.cylinder(y, x) : RAPIER.ColliderDesc.cuboid(x, y, z);
      world.createCollider(collider.setMass(obj.mass).setFriction(obj.friction).setRestitution(obj.bounce)
        .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Max), body);
      if (obj.shape === 'car') {
        const controller = world.createVehicleController(body);
        controller.indexUpAxis = 1;
        controller.setIndexForwardAxis = 2;
        const wheels = vehicleWheels(obj.size);
        wheels.forEach((wheel, index) => {
          controller.addWheel(xyz([wheel.x, wheel.y, wheel.z]), xyz([0, -1, 0]), xyz([-1, 0, 0]), wheel.rest, wheel.radius);
          controller.setWheelSuspensionStiffness(index, 32);
          controller.setWheelFrictionSlip(index, (wheel.steering ? obj.vehicle?.frontGrip : obj.vehicle?.rearGrip) ?? 2);
        });
        car = { controller, wheels, controls: obj.controls || [], rearGrip: obj.vehicle?.rearGrip ?? 2,
          sideGrip: wheels.map((_, i) => controller.wheelSideFrictionStiffness(i) ?? 1), previousHandbrake: 0, index: -1 };
      }
    }
    const dynamic = entries.filter(({ obj }) => obj.body === 'dynamic');
    const poses = new Float32Array((ticks + 1) * dynamic.length * 7);
    const wheels = car ? new Float32Array((ticks + 1) * car.wheels.length * 3) : null;
    for (let tick = 0; tick <= ticks; tick++) {
      if (tick) {
        if (car) {
          const time = (tick - 1) / SCENE3D_STEP;
          while (car.controls[car.index + 1]?.at <= time) car.index++;
          const { throttle = .45, steer = 0, brake = 0, handbrake = 0 } = car.controls[car.index] || {};
          car.wheels.forEach((wheel, i) => {
            const rearLock = wheel.steering ? 0 : handbrake;
            car.controller.setWheelEngineForce(i, throttle * 1700 * (1 - Math.max(brake, rearLock)));
            car.controller.setWheelSteering(i, wheel.steering ? steer * .5 : 0);
            car.controller.setWheelBrake(i, Math.max(brake * 125, rearLock * 245));
            if (!wheel.steering && rearLock !== car.previousHandbrake) {
              car.controller.setWheelFrictionSlip(i, car.rearGrip * (1 - rearLock * .86));
              car.controller.setWheelSideFrictionStiffness(i, car.sideGrip[i] * (1 - rearLock * .86));
            }
          });
          car.previousHandbrake = handbrake;
          car.controller.updateVehicle(world.timestep, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC);
        }
        world.step();
      }
      dynamic.forEach(({ body }, index) => {
        const p = body.translation(), q = body.rotation();
        poses.set([p.x, p.y, p.z, q.x, q.y, q.z, q.w], (tick * dynamic.length + index) * 7);
      });
      if (car) car.wheels.forEach((wheel, i) => wheels.set([
        tick ? car.controller.wheelSuspensionLength(i) ?? wheel.rest : wheel.rest,
        car.controller.wheelRotation(i) ?? 0, car.controller.wheelSteering(i) ?? 0,
      ], (tick * car.wheels.length + i) * 3));
    }
    return { ticks, ids: dynamic.map(({ obj }) => obj.id), poses, wheels };
  } finally { world.free(); }
}

bake(workerData).then(result => parentPort.postMessage(result,
  [result.poses.buffer, ...(result.wheels ? [result.wheels.buffer] : [])]),
error => parentPort.postMessage({ error: error.message }));
