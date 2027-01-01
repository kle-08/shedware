// A graphics app that shows a model that came with it (env.model), for graphics-model-test.mjs: the file is
// read in the app's worker (shedware/model: three.js's loader), the picture inside it becomes a texture, its
// animation plays, and a second copy stands beside the first.
import * as THREE from "three";
import { readModel } from "shedware/model";
import { clone } from "three/addons/utils/SkeletonUtils.js";

const size = (b) => (b ? `${b.byteLength} bytes` : "null");

export const start = async (canvas, env) => {
  const renderer = new THREE.WebGLRenderer({ canvas });
  renderer.setSize(env.width, env.height, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101010);
  const camera = new THREE.OrthographicCamera(-2, 2, 2, -2, 0, 10);
  camera.position.z = 5;

  const bytes = await env.model("board");
  console.log("board:", size(bytes));
  // A game asks for all its models at once, when it starts: none may be lost on the way.
  const many = await Promise.all(Array.from({ length: 20 }, () => env.model("board")));
  console.log(`20 asked at once: ${many.filter(Boolean).length} arrived`);
  console.log("missing:", size(await env.model("no-such-model")));
  console.log("a name that is not a name:", size(await env.model("../app")));
  console.log("not a model file:", size(await env.model("fake")));
  console.log("larger than a model may be:", size(await env.model("huge")));

  // What the app's own code made reads back through fetch (the loader reads the model's picture this way); an
  // address does not.
  const own = URL.createObjectURL(new Blob(["made here"], { type: "text/plain" }));
  console.log("a blob the app made:", await (await fetch(own)).text());
  URL.revokeObjectURL(own);
  console.log("…once given up:", await fetch(own).then(() => "read", () => "refused"));
  console.log("an address:", await fetch("https://example.com/").then(() => "read", () => "refused"));

  // The model when there is one, a plain board when there is none: the app draws either way.
  if (bytes) {
    const gltf = await readModel(bytes);
    let meshes = 0;
    let image = "none";
    gltf.scene.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      const img = o.material.map && o.material.map.image;
      if (img) image = `${img.constructor.name} ${img.width}x${img.height}`;
    });
    console.log(`read: meshes ${meshes}, picture ${image}, animations ${gltf.animations.length}`);
    scene.add(gltf.scene);
    const mixer = new THREE.AnimationMixer(gltf.scene);
    mixer.clipAction(gltf.animations[0]).play();
    mixer.update(0.5);
    console.log("half a second into its animation it stands at x =", gltf.scene.children[0].position.x.toFixed(2));
    const second = clone(gltf.scene);
    second.position.y = -1.5;
    scene.add(second);
    console.log("copies on stage:", scene.children.length);
  } else scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6), new THREE.MeshBasicMaterial({ color: 0x3366cc })));
  renderer.render(scene, camera);
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  gl.readPixels(Math.round(gl.drawingBufferWidth * 0.55), Math.round(gl.drawingBufferHeight * 0.6), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  console.log("on the board:", [...px.slice(0, 3)].join(","));

  // Requests the shell would refuse, posted around the OS's own code: they must not hold a later one back.
  for (let i = 0; i < 6; i++) self.postMessage({ type: "gfx-model", id: "x" + i, name: "board" });
  for (let i = 0; i < 6; i++) self.postMessage({ type: "gfx-model", id: 9000 + i, name: "../board" });
  console.log("after a dozen requests that are refused:", size(await env.model("board")));

  // The run's count: after it, a model is answered "none" (64 in a run; 25 were asked for above).
  const rest = await Promise.all(Array.from({ length: 50 }, () => env.model("board")));
  console.log(`50 more asked: ${rest.filter(Boolean).length} arrived`);
  console.log("a file that is not a model, read:", await readModel(new ArrayBuffer(64)).then(() => "a model", () => "an error"));
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
};
