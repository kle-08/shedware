// The skins that come with the code: a few looks a new owner can pick before they have had one built, each a
// different kind of shell (layout, how apps are reached, style). They are files of the repository
// (host-web/skins/<id>/skin.js, with a small picture beside it), listed here by hand. A bundled skin is offered,
// served, applied (against a device's signature) and built upon like a stored one; it cannot be deleted.
// The id is the one the build gave it: "skin-" and eight hex digits of its source's hash, so a changed file
// has to be listed under its new id (tests/bundled-skins-test.mjs).
import { paths } from "../config/paths.ts";
import { isPlainFile } from "../lib/no-links.ts";

/** The id of a skin: "skin-" and eight hex digits of its source's hash (build/skin-builder.mjs). */
export const SKIN_ID = /^skin-[0-9a-f]{8}$/;

export type BundledSkin = { id: string; name: { en: string; vi: string } };

export const BUNDLED_SKINS: BundledSkin[] = [
  { id: "skin-99f26795", name: { en: "Neo-brutalism", vi: "Neo-brutalism" } },
  { id: "skin-b52f2744", name: { en: "Glass taskbar", vi: "Thanh tác vụ kính" } },
  { id: "skin-0296db85", name: { en: "Terminal", vi: "Terminal" } },
];

export const isBundledSkin = (id: string): boolean => BUNDLED_SKINS.some((s) => s.id === id);

/**
 * Where a file of a skin is: in the repository for a bundled skin, else in the registry.
 * @param id a skin id, already checked for its shape
 * @param file "skin.js" or the name of its picture
 */
export const skinFile = (id: string, file: string): string =>
  isBundledSkin(id) ? paths.bundledSkins(id, file) : paths.registry("presentations", id, file);

/** The bundled skins whose source is there (a checkout that lost one does not offer it). */
export const bundledSkins = (): BundledSkin[] => BUNDLED_SKINS.filter((s) => isPlainFile(paths.bundledSkins(s.id, "skin.js")));
