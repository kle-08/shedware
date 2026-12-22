// A graphics app: one module that draws with three.js on the canvas it is given.
// It runs in a worker, not on a page. Read CLAUDE.md before changing how it starts.
import * as THREE from "three";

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
  sprite.scale.set(c.width / c.height, 1, 1);
  return sprite;
};

export const start = (canvas, env) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(env.dpr, 2));
  renderer.setSize(env.width, env.height, false); // false: the canvas has no CSS size to set

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x10141c);
  const camera = new THREE.PerspectiveCamera(50, env.width / env.height, 0.1, 100);
  camera.position.set(0, 1.2, 5);
  camera.lookAt(0, 0, 0);

  scene.add(new THREE.AmbientLight(0xffffff, 0.5));
  const sun = new THREE.DirectionalLight(0xffffff, 2);
  sun.position.set(3, 5, 4);
  scene.add(sun);

  const cube = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.4, 1.4), new THREE.MeshStandardMaterial({ color: 0xff7a1a, roughness: 0.4 }));
  scene.add(cube);

  // State that outlives the window: the app's own storage (text values).
  let taps = Number(env.storage.get("taps") || 0);
  let counter = label(`Taps: ${taps}`);
  counter.position.set(0, 2, 0);
  scene.add(counter);
  const showTaps = () => {
    scene.remove(counter);
    counter.material.map.dispose();
    counter.material.dispose();
    counter = label(`Taps: ${taps}`);
    counter.position.set(0, 2, 0);
    scene.add(counter);
  };

  // Input arrives on the canvas as on a page: pointerdown / pointermove / pointerup, wheel, and keydown /
  // keyup on window. Positions are in CSS pixels from the top left of the window.
  canvas.addEventListener("pointerdown", () => {
    taps++;
    env.storage.set("taps", String(taps));
    cube.material.color.setHSL((taps * 0.13) % 1, 0.8, 0.55);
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
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    cube.rotation.x += dt * 0.6;
    cube.rotation.y += dt * 0.9;
    renderer.render(scene, camera);
  });
};
