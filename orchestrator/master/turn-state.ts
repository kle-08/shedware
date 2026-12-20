// The two lists of a turn's state that are cut to the NEWEST entries: the remembered facts and the uploaded
// files. Both used to be read with `entities.query`, which returns a type's entities in id order, oldest
// first: past the limit the master was shown the OLDEST facts and never a newer one, and the newest uploads
// were missing from a list labelled "newest first".
import { ALL_GRANTS } from "../storage/entities.mjs";
import { STYLE_TOPIC } from "./owner-style.mjs";

/** How many remembered facts a turn shows. The distiller is asked to keep at most this many. */
export const FACTS_SHOWN = 40;
/** How many uploaded files a turn lists. */
export const FILES_SHOWN = 20;

/**
 * The facts the master is shown: the most recently written or changed notes that are not style rules (those
 * have their own block), newest first.
 */
export const factsForMaster = (entities: any): string[] =>
  (entities.listByType({ type: "note", status: "active", grants: ALL_GRANTS, limit: 500 }).items || [])
    .filter((e: any) => e.data?.topic !== STYLE_TOPIC)
    .map((e: any) => e.data?.text)
    .filter(Boolean)
    .slice(0, FACTS_SHOWN);

/** The uploaded files the master can refer to: the most recently uploaded or changed, newest first. */
export const filesForMaster = (entities: any): { id: string; name: string; mime: string; summary: string | null }[] =>
  (entities.listByType({ type: "file", status: "active", grants: ALL_GRANTS, limit: FILES_SHOWN }).items || []).map((e: any) => ({
    id: e.id,
    name: e.data.name,
    mime: e.data.mime,
    summary: e.data.summary || null,
  }));
