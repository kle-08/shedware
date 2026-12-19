// Test fixture (not shipped): a broken master skin whose initSkin throws. The core must
// catch it, revert the skin pointer to the dev baseline, and render anyway.
globalThis.__PAI_SKIN = () => { throw new Error("boom skin"); };
