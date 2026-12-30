// Flat boards on a pixel grid. One unit = one art pixel, origin at the bottom left of the window.
import * as THREE from "three";

const PLANE = new THREE.PlaneGeometry(1, 1).translate(0.5, 0.5, 0);

export const pixelTexture = (canvas, repeat = false) => {
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.SRGBColorSpace;
  t.magFilter = t.minFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  if (repeat) t.wrapS = THREE.RepeatWrapping;
  return t;
};

export const makeStage = (canvas, env, background) => {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false });
  renderer.toneMapping = THREE.NoToneMapping;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(background);
  const camera = new THREE.OrthographicCamera(0, 1, 1, 0, -10, 10);
  const stage = { w: 200, h: 200, k: 3, css: 2, ground: 60 };

  stage.resize = (width, height, dpr) => {
    const ratio = Math.min(dpr || 1, 2);
    const W = Math.max(1, Math.floor(width * ratio)), H = Math.max(1, Math.floor(height * ratio));
    renderer.setPixelRatio(ratio);
    renderer.setSize(width, height, false);
    // k: how many real pixels one art pixel takes, always whole, so every edge is sharp. A wide window sees
    // farther ahead; an upright phone sees about 190 pixels of the world.
    const aspect = W / H;
    const across = aspect < 1 ? 195 : Math.min(400, 215 + (aspect - 1) * 230);
    stage.k = Math.max(ratio > 1.5 ? 3 : 2, Math.min(Math.round(W / across), Math.floor(H / 136)));
    stage.css = stage.k / ratio; // CSS pixels in one unit
    stage.w = W / stage.k;
    stage.h = H / stage.k;
    stage.ground = Math.round(aspect < 0.9 ? stage.h * 0.37 : Math.min(72, Math.max(38, stage.h * 0.27)));
    camera.right = stage.w;
    camera.top = stage.h;
    camera.updateProjectionMatrix();
  };
  stage.snap = (v) => Math.round(v * stage.k) / stage.k;
  stage.render = () => renderer.render(scene, camera);
  stage.loop = (fn) => renderer.setAnimationLoop(fn);

  /** A board of w by h units; `order` decides what is in front. */
  stage.board = (texture, w, h, order) => {
    const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthTest: false, depthWrite: false });
    const mesh = new THREE.Mesh(PLANE, material);
    mesh.scale.set(w, h, 1);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    scene.add(mesh);
    return {
      mesh, w, h,
      at(x, y) { mesh.position.set(stage.snap(x), stage.snap(y), 0); },
      show(on) { mesh.visible = on; },
      map(t, tw, th) { material.map = t; mesh.scale.set(tw, th, 1); },
    };
  };
  /** A board whose picture is painted again when what it says changes. */
  stage.paper = (canvasEl, order) => {
    const texture = pixelTexture(canvasEl);
    const board = stage.board(texture, canvasEl.width, canvasEl.height, order);
    const g = canvasEl.getContext("2d");
    let said = null;
    board.paint = (key, draw) => {
      if (key === said) return;
      said = key;
      g.clearRect(0, 0, canvasEl.width, canvasEl.height);
      draw(g);
      texture.needsUpdate = true;
    };
    return board;
  };
  return stage;
};
