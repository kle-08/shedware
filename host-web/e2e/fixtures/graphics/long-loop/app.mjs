import * as THREE from "three";

// start() never leaves a loop. The page ends the worker when it has answered nothing for ten checks.
export const start = (canvas, env) => {
  new THREE.WebGLRenderer({ canvas }).setSize(env.width, env.height, false);
  for (;;) Math.sqrt(2);
};
