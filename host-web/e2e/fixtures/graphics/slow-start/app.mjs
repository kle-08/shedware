import * as THREE from "three";

// start() returns late (seven seconds), then draws. Slow, not broken.
export const start = async (canvas, env) => {
  const renderer = new THREE.WebGLRenderer({ canvas });
  renderer.setSize(env.width, env.height, false);
  await new Promise((r) => setTimeout(r, 7000));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x203040);
  const camera = new THREE.PerspectiveCamera(50, env.width / env.height, 0.1, 10);
  camera.position.z = 3;
  scene.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshNormalMaterial()));
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
};
