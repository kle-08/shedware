// A graphics app: one module that draws with three.js on the canvas it is given.
// It runs in a worker, not on a page. Read CLAUDE.md before changing how it starts.
// This starter already meets the first points of "The standard" there (an environment to reflect, a light
// that casts soft shadows, tone mapping, materials that differ): keep that part.
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";

/** Text drawn on a small canvas and shown as a sprite: the way to put words on screen (there is no HTML). */
const label = (text, { size = 48, color = "#ffffff" } = {}) => {
  const c = document.createElement("canvas");
  const g = c.getContext("2d");
  g.font = `600 ${size}px sans-serif`;
  c.width = Math.ceil(g.measureText(text).width) + 16;
  c.height = size + 16;
  g.font = `600 ${size}px sans-serif`;
  g.fillStyle = color;
  g.textBaseline = "middle";
  g.fillText(text, 8, c.height / 2);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), transparent: true, depthTest: false }));
  sprite.scale.set((c.width / c.height) * 0.3, 0.3, 1);
  return sprite;
};

/** A texture painted in code: the grain of a wooden table. There are no image files. */
const woodTexture = () => {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d");
  g.fillStyle = "#8a5a33";
  g.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 90; i++) {
    const y = (i * 37) % 256;
    g.strokeStyle = `rgba(${i % 2 ? "60,34,14" : "170,120,74"},${0.08 + ((i * 7) % 10) / 60})`;
    g.lineWidth = 1 + ((i * 5) % 3);
    g.beginPath();
    g.moveTo(0, y);
    g.bezierCurveTo(80, y + ((i * 11) % 9) - 4, 170, y - ((i * 13) % 9) + 4, 256, y);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(3, 3);
  return t;
};

export const start = (canvas, env) => {
  // Quality, chosen once: a small window is a phone.
  const phone = Math.min(env.width, env.height) < 500;

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(env.dpr, 2));
  renderer.setSize(env.width, env.height, false); // false: the canvas has no CSS size to set
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a2030);
  // Surroundings for metal, glass and gloss to reflect; without them they are black.
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environmentIntensity = 0.7;

  const camera = new THREE.PerspectiveCamera(42, env.width / env.height, 0.1, 50);
  camera.position.set(0, 1.15, 3.6);
  camera.lookAt(0, 0.55, 0);

  // One light that casts soft shadows, its shadow camera fitted to the scene.
  const sun = new THREE.DirectionalLight(0xfff0dc, 2.4);
  sun.position.set(2.5, 4.5, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(phone ? 1024 : 2048, phone ? 1024 : 2048);
  Object.assign(sun.shadow.camera, { left: -3, right: 3, top: 3, bottom: -3, near: 0.5, far: 14 });
  sun.shadow.bias = -0.0004;
  sun.shadow.radius = 4;
  scene.add(sun);

  // Materials that say what each thing is made of.
  const table = new THREE.Mesh(new THREE.PlaneGeometry(14, 14), new THREE.MeshStandardMaterial({ map: woodTexture(), roughness: 0.75 }));
  table.rotation.x = -Math.PI / 2;
  table.receiveShadow = true;
  scene.add(table);

  // A thing built from parts: a glossy plastic block with a polished metal knob.
  const block = new THREE.Group();
  const body = new THREE.Mesh(
    new RoundedBoxGeometry(1, 1, 1, 6, 0.12),
    new THREE.MeshPhysicalMaterial({ color: 0xff7a1a, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.15 }),
  );
  const knob = new THREE.Mesh(new THREE.SphereGeometry(0.16, 32, 16), new THREE.MeshStandardMaterial({ color: 0xdfe3ea, metalness: 1, roughness: 0.18 }));
  knob.position.y = 0.6;
  for (const m of [body, knob]) m.castShadow = m.receiveShadow = true;
  block.add(body, knob);
  block.position.y = 0.5;
  block.rotation.y = 0.5;
  scene.add(block);

  // State that outlives the window: the app's own storage (text values).
  let taps = Number(env.storage.get("taps") || 0);
  let counter = label(`Taps: ${taps}`);
  counter.position.set(0, 1.75, 0);
  scene.add(counter);
  const showTaps = () => {
    scene.remove(counter);
    counter.material.map.dispose(); // what is replaced is disposed of
    counter.material.dispose();
    counter = label(`Taps: ${taps}`);
    counter.position.set(0, 1.75, 0);
    scene.add(counter);
  };

  // Input arrives on the canvas as on a page: pointerdown / pointermove / pointerup, wheel, and keydown /
  // keyup on window. Positions are in CSS pixels from the top left of the window.
  let speed = 0; // upward, metres a second: a press makes the block hop
  let spin = block.rotation.y;
  canvas.addEventListener("pointerdown", () => {
    taps++;
    env.storage.set("taps", String(taps));
    body.material.color.setHSL((taps * 0.13) % 1, 0.8, 0.55);
    if (block.position.y <= 0.5) speed = 3.2;
    spin += Math.PI / 2;
    env.sound.play({ wave: "triangle", freq: [520, 780], duration: 0.12, volume: 0.4 }); // heard as well as seen
    showTaps();
  });

  env.on("resize", ({ width, height }) => {
    renderer.setSize(width, height, false);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  });

  // One loop, driven by the renderer. While the window is hidden or another graphics app is in front, no
  // frame is drawn; use the time between frames (dt), never a frame count, to move things.
  let last = 0;
  renderer.setAnimationLoop((now) => {
    const dt = Math.min(0.1, (now - last) / 1000 || 0);
    last = now;
    // Movement with weight: the hop is thrown and falls, the turn eases to where it is going.
    speed -= 9.81 * dt;
    block.position.y = Math.max(0.5, block.position.y + speed * dt);
    if (block.position.y === 0.5 && speed < -1) env.sound.play({ wave: "noise", duration: 0.08, filter: 500, volume: 0.25 }); // the landing
    if (block.position.y === 0.5) speed = 0;
    block.rotation.y += (spin - block.rotation.y) * Math.min(1, dt * 8);
    renderer.render(scene, camera);
  });
};
