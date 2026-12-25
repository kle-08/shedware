// A graphics app that draws with a picture the OS made for it (env.picture), for graphics-picture-test.mjs:
// a sheet of two frames shown on a flat board under a camera with no perspective, the way a 2D game is drawn.
import * as THREE from "three";

export const start = async (canvas, env) => {
  const renderer = new THREE.WebGLRenderer({ canvas });
  renderer.setSize(env.width, env.height, false);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x101010);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
  camera.position.z = 5;

  const sheet = await env.picture("sheet");
  console.log("sheet:", sheet ? `${sheet.width}x${sheet.height}` : "null");
  const small = await env.picture("sheet", { width: 32 });
  console.log("sheet at width 32:", small ? `${small.width}x${small.height}` : "null");
  const huge = await env.picture("sheet", { width: 4096 });
  console.log("sheet at width 4096:", huge ? `${huge.width}x${huge.height}` : "null");
  // A game asks for all its pictures at once, when it starts: none may be lost on the way.
  const many = await Promise.all(Array.from({ length: 80 }, () => env.picture("sheet", { width: 16 })));
  console.log(`80 asked at once: ${many.filter(Boolean).length} arrived`);
  for (const b of many) b && b.close();
  const missing = await env.picture("no-such-picture");
  console.log("missing:", missing ? "a bitmap" : "null");
  const bad = await env.picture("../../etc/passwd");
  console.log("a name that is not a name:", bad ? "a bitmap" : "null");

  // The picture when there is one, a plain colour when there is none: the app draws either way.
  const material = new THREE.MeshBasicMaterial(sheet ? { map: new THREE.CanvasTexture(sheet) } : { color: 0x3366cc });
  if (material.map) material.map.colorSpace = THREE.SRGBColorSpace;
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(1.6, 1.6), material));
  // Which way up is it? The sheet's top row is lighter than its bottom row (graphics-picture-test.mjs): read
  // one pixel near the top of the board and one near the bottom, from the frame just drawn.
  renderer.render(scene, camera);
  const gl = renderer.getContext();
  const at = (fx, fy) => {
    const px = new Uint8Array(4);
    gl.readPixels(Math.round(gl.drawingBufferWidth * fx), Math.round(gl.drawingBufferHeight * fy), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return [...px.slice(0, 3)].join(",");
  };
  // readPixels counts rows from the bottom: 0.8 is near the top of the screen.
  console.log(`upper left ${at(0.3, 0.8)} lower left ${at(0.3, 0.2)} upper right ${at(0.7, 0.8)}`);
  // The same picture drawn onto a canvas first (a tile map is composed this way), the way CLAUDE.md says to.
  if (sheet) {
    const c = document.createElement("canvas");
    c.width = 64;
    c.height = 32;
    const g = c.getContext("2d");
    g.save();
    g.translate(0, 32);
    g.scale(1, -1);
    g.drawImage(sheet, 0, 0, 64, 32);
    g.restore();
    const composed = new THREE.CanvasTexture(c);
    composed.colorSpace = THREE.SRGBColorSpace;
    material.map = composed;
    material.needsUpdate = true;
    renderer.render(scene, camera);
    console.log(`composed upper left ${at(0.3, 0.8)} lower left ${at(0.3, 0.2)}`);
  }
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
};
