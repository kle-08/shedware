// pai:os app in JavaScript. Export init() + onEvent(eventJson). Build the real app over this.
import { present } from 'pai:os/view@0.1.0';
import { get, put } from 'pai:os/storage@0.1.0';
import { write } from 'pai:os/log@0.1.0';

let state = {};
const render = () => present(JSON.stringify({ style: '', root: { t: 'div', txt: 'Hello' } }));
export function init() { render(); }
export function onEvent(eventJson) { let e; try { e = JSON.parse(eventJson); } catch { return; } render(); }
