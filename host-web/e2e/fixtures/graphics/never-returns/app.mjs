import * as THREE from "three";

// start() waits for something that never comes. Nothing throws: the app just does not start.
export const start = async (canvas, env) => {
  new THREE.WebGLRenderer({ canvas }).setSize(env.width, env.height, false);
  console.log("before the wait");
  await new Promise(() => {});
};
