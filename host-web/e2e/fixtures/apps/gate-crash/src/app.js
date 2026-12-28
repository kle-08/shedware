// Fixture app written in JavaScript, for the flow runner's test (host-web/e2e/flow-run-test.mjs): an app that
// fails as it starts, so the shell shows its error view in place of the app. A flow on it must fail, not be
// taken for one that could not run. Static, English.
import { present } from 'pai:os/view@0.1.0';

export function init() {
  throw new Error('gate-crash fails on purpose as it starts');
}

export function onEvent() {
  present(JSON.stringify({ style: '', root: { t: 'div', txt: 'never shown' } }));
}
