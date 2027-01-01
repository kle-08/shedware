// Reads a model an app was handed (env.model): an app imports it as `shedware/model`. It runs in the worker as
// part of the app and is three.js's own loader with one thing set.
//
// The loader picks how it reads the pictures inside a model file from the browser's name: for a Safari it takes
// to be older than 17 (any browser on an iPhone that is not Safari itself is named that way) and an old
// Firefox it uses an image element, which a worker does not have, and the model came out with no picture.
// Here it always reads them as bitmaps, which is the one way there is in a worker.
import { ImageBitmapLoader } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

/**
 * @param {ArrayBuffer} bytes what env.model(name) gave
 * @returns {Promise<{scene: Object, scenes: Object[], animations: Object[], cameras: Object[], asset: Object}>} what GLTFLoader gives
 * @throws {Error} when the bytes are not a model the loader can read
 */
export const readModel = (bytes) => {
  const loader = new GLTFLoader();
  loader.register((parser) => {
    parser.textureLoader = new ImageBitmapLoader(parser.options.manager);
    return { name: "SHEDWARE_pictures_as_bitmaps" };
  });
  return loader.parseAsync(bytes, "");
};
