import * as THREE from "three";
import RAPIER from "@dimforge/rapier3d-compat";

// A pile of balls in a box and a block that pushes it, on the physics engine a graphics app may import. What
// it logs is what graphics-physics-test.mjs reads.
export const start = async (canvas, env) => {
  const t0 = performance.now();
  await RAPIER.init();
  console.log("physics ready in " + Math.round(performance.now() - t0) + " ms, version " + RAPIER.version());
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(env.dpr, 2));
  renderer.setSize(env.width, env.height, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1b2430);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 2.5));
  const camera = new THREE.PerspectiveCamera(45, env.width / env.height, 0.1, 50);
  camera.position.set(0, 2.2, 5.5);
  camera.lookAt(0, 0.8, 0);

  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  world.timestep = 1 / 60;
  // A box to hold the pile: a floor and four walls.
  for (const [hx, hy, hz, x, y, z] of [
    [1.5, 0.1, 1.5, 0, -0.1, 0],
    [0.05, 1, 1.5, -1.5, 1, 0],
    [0.05, 1, 1.5, 1.5, 1, 0],
    [1.5, 1, 0.05, 0, 1, -1.5],
    [1.5, 1, 0.05, 0, 1, 1.5],
  ])
    world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, hz).setTranslation(x, y, z).setFriction(0.9));
  const floor = new THREE.Mesh(new THREE.BoxGeometry(3, 0.2, 3), new THREE.MeshStandardMaterial({ color: 0x8a6a4a }));
  floor.position.y = -0.1;
  scene.add(floor);
  const things = [];
  for (let i = 0; i < 20; i++) {
    const r = 0.2 + (i % 3) * 0.04;
    const body = world.createRigidBody(
      RAPIER.RigidBodyDesc.dynamic().setTranslation(((i % 5) - 2) * 0.45, 1 + Math.floor(i / 5) * 0.6, ((i * 7) % 5) * 0.3 - 0.6),
    );
    world.createCollider(RAPIER.ColliderDesc.ball(r).setRestitution(0.25).setFriction(0.8), body);
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(r, 24, 16), new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(i / 20, 0.6, 0.6), roughness: 0.9 }));
    scene.add(mesh);
    things.push({ body, mesh });
  }
  // Something the player moves: it pushes the pile, it is not pushed back.
  const pusher = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(-1.2, 0.3, 0));
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.1, 0.3, 0.6), pusher);
  const pusherMesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.6, 1.2), new THREE.MeshStandardMaterial({ color: 0xcccccc, metalness: 0.6, roughness: 0.3 }));
  scene.add(pusherMesh);

  let last = 0,
    acc = 0,
    steps = 0,
    said = false;
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.1, (now - last) / 1000 || 0);
    last = now;
    acc += dt;
    while (acc >= world.timestep) {
      pusher.setNextKinematicTranslation({ x: -1.2 + Math.min(1.6, steps / 90), y: 0.3, z: 0 });
      world.step();
      acc -= world.timestep;
      steps++;
    }
    for (const { body, mesh } of things) {
      const p = body.translation(),
        q = body.rotation();
      mesh.position.set(p.x, p.y, p.z);
      mesh.quaternion.set(q.x, q.y, q.z, q.w);
    }
    const pp = pusher.translation();
    pusherMesh.position.set(pp.x, pp.y, pp.z);
    renderer.render(scene, camera);
    if (!said && steps >= 240) {
      said = true;
      const ys = things.map((t) => t.body.translation().y);
      const xs = things.map((t) => t.body.translation().x);
      console.log(
        `after ${steps} steps: lowest ${Math.min(...ys).toFixed(2)}, highest ${Math.max(...ys).toFixed(2)}, inside the box ${things.filter((t) => Math.abs(t.body.translation().x) < 1.5 && t.body.translation().y > 0).length}/20, leftmost ball x ${Math.min(...xs).toFixed(2)}, pusher x ${pp.x.toFixed(2)}`,
      );
    }
  });
};
