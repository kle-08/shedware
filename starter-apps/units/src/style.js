export const CSS = `
.u{--mono:ui-monospace,"SF Mono",SFMono-Regular,Menlo,"Roboto Mono","DejaVu Sans Mono",monospace;
  --serif:"Iowan Old Style","Times New Roman",Georgia,"DejaVu Serif",serif;
  background:var(--bg);color:var(--fg);box-sizing:border-box;width:100%;touch-action:manipulation;-webkit-tap-highlight-color:transparent}
.u *{box-sizing:border-box}
.u button{font:inherit;color:var(--fg);background:none;border:0;border-radius:2px;padding:0;margin:0;min-width:0;min-height:0;
  box-shadow:none;cursor:pointer;touch-action:manipulation}
.wait{visibility:hidden}
/* A press only changes colour: nothing from the OS base style may scale, shift, fade or ease any part of the app.
   Two exceptions: the needle (placed by an inline transform) and the window's sheet (its own entrance). */
.u,.u *:not(.needle):not(.sheet){transform:none!important;scale:none!important;translate:none!important;
  transition:none!important;animation:none!important}
.u button,.u button:hover,.u button:focus,.u button:active,.u input,.u input:focus{box-shadow:none!important}
.u button:active{background:var(--line)}
.u button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}

.rail{display:grid;grid-template-columns:repeat(10,1fr);border-bottom:1px solid var(--line);flex:none}
.u .rail button{height:44px;position:relative;color:var(--muted);border-radius:0;display:flex;align-items:center;justify-content:center}
.rail .sy{font:italic 21px/1 var(--serif)}
.u .rail .on{color:var(--fg)}
.rail .on::after{content:"";position:absolute;left:0;right:0;bottom:-1px;height:3px;background:var(--accent)}

.io{display:grid;grid-template-columns:minmax(0,1fr) 84px;column-gap:12px}
.inrow{display:flex;align-items:center;border-bottom:1px solid var(--line);height:48px}
.u .inrow input{flex:1;min-width:0;width:100%;height:47px;padding:0;margin:0;border:0;border-radius:0;background:none;box-shadow:none;
  color:var(--fg);font:400 25px/1 var(--mono);font-variant-numeric:tabular-nums}
.u .inrow input:focus{outline:none}.inrow:focus-within{border-bottom-color:var(--accent)}
.u .inrow input::placeholder{color:var(--muted);opacity:1;font-size:16px}
.u .inrow button{width:40px;height:44px;flex:none;color:var(--muted);font:400 21px/1 var(--mono)}
.u .inrow .neg{color:var(--fg)}
.u .inrow .idle{opacity:.4}
.cap{height:44px;display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--muted);white-space:nowrap;overflow:hidden}
.cap b{color:var(--fg);font-weight:600}
.cap .ell{overflow:hidden;text-overflow:ellipsis}
.cap .warn{color:var(--accent);white-space:normal;line-height:1.3}
.u .res{height:56px;width:100%;display:flex;align-items:center;justify-content:flex-start;text-align:left;white-space:pre;overflow:hidden;
  font-family:var(--mono);font-variant-numeric:tabular-nums;font-weight:500;letter-spacing:-.02em;line-height:1;
  font-size:min(var(--max),calc((var(--room)) / (var(--n) * .6)))}
.res .ex{font-size:.62em;letter-spacing:-.04em}
.u .res.none{color:var(--line)}
.u .unit{height:48px;width:100%;background:var(--surface);border:1px solid var(--line);font:500 17px/1 var(--mono);display:flex;
  align-items:center;justify-content:center;gap:7px;white-space:nowrap}
.unit svg{width:9px;height:6px;flex:none}
.u .swap{height:44px;width:100%;display:flex;align-items:center;justify-content:center}
.swap svg{width:22px;height:22px}
.unit path,.swap path{fill:none;stroke:var(--muted);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.swap path{stroke:var(--fg)}
.side{display:flex;flex-direction:column}
.side .unit:last-child{margin-top:4px}

.ruler{display:block;width:100%;height:auto;overflow:visible}
.tk{stroke:var(--fg);stroke-width:1;fill:none}
.fine{stroke:var(--muted);opacity:.75}
.lb{fill:var(--fg);font:12px var(--mono)}
.un{fill:var(--muted)}
.needle line{stroke:var(--accent);stroke-width:1.6}
.needle polygon{fill:var(--accent)}
.needle.off line{stroke:var(--muted)}.needle.off polygon{fill:var(--muted)}

.foot{display:flex;align-items:center;justify-content:space-between;gap:10px}
.rule{font:12px/1.3 var(--mono);color:var(--muted);min-width:0}
.u .all{height:44px;flex:none;font-size:12.5px;color:var(--fg);display:flex;align-items:center;gap:5px;padding-left:8px}
.all svg{width:9px;height:9px}.all path{fill:none;stroke:var(--accent);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}

.ph{display:flex;align-items:center;justify-content:space-between;font-size:15px;font-weight:600;height:44px;flex:none}
.u .ph button{height:44px;padding:0 0 0 20px;font-size:14px;font-weight:500;color:var(--accent)}
.grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:1px;background:var(--line);border:1px solid var(--line)}
.u .grid button,.gap{background:var(--bg)}
.u .grid button{height:60px;border-radius:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:5px;padding:0 3px;position:relative}
.u .grid button:active{background:var(--line)}
.grid .s{font:500 17px/1 var(--mono);white-space:nowrap}
.grid .n{font-size:11.5px;line-height:1.2;color:var(--muted);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.grid .on::after{content:"";position:absolute;left:0;right:0;top:0;height:3px;background:var(--accent)}

/* home tile */
.tile{height:100%;overflow:hidden;display:flex;flex-direction:column}
.tile .body{flex:1;min-height:0;display:flex;flex-direction:column;justify-content:space-between;padding:8px 14px 0}
.tile .res{--max:54px;--room:100vw - 126px}
.tile .pick{flex:1;padding:0 14px}

/* window */
.win{min-height:100vh;padding-bottom:32px}
/* the body has a layer of its own, as the rail does: nothing below the picker (5) may lie over its controls */
.win .rail{position:relative;background:var(--bg);z-index:3}
@media (min-height:400px){.win .rail{position:sticky;top:0}} /* in a very low frame a sticky rail would cover the body */
.win .body{position:relative;z-index:2;max-width:960px;margin:0 auto;padding:20px 18px 0}
.win .res{--max:60px;--room:100vw - 136px;height:72px}
.win .ruler{margin:18px 0 4px}
.win .rwide{display:none}
.win .foot{min-height:40px}
.win .rule{font-size:13px;white-space:normal}
.tbl{margin-top:16px;border-top:1px solid var(--fg)}
.tbl h2{font-size:14px;font-weight:600;margin:14px 0 8px}
.rows{display:grid;grid-template-columns:minmax(0,1fr);column-gap:40px}
.u .rows button{height:46px;border-radius:0;border-bottom:1px solid var(--line);display:grid;grid-template-columns:66px minmax(0,1fr) auto;
  align-items:center;gap:8px;text-align:left;position:relative;padding:0 2px 0 10px}
.rows .s{font:500 15px/1 var(--mono);white-space:nowrap}
.rows .n{font-size:13px;color:var(--muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.rows .v{font:15px/1 var(--mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.rows .on::before{content:"";position:absolute;left:0;top:10px;bottom:10px;width:3px;background:var(--accent)}
.rows .src .s,.rows .src .v{color:var(--muted)}
.scrim{position:fixed;inset:0;background:color-mix(in srgb,var(--bg) 70%,transparent);z-index:5;display:flex;align-items:flex-end;justify-content:center}
.sheet{width:100%;max-width:520px;background:var(--bg);border-top:1px solid var(--muted);padding:6px 18px 24px;animation:rise .22s ease-out}
@keyframes rise{from{transform:translateY(24px);opacity:0}}
@media (hover:hover){
  .u .rail button:hover{color:var(--fg)}
  .u .unit:hover{border-color:var(--muted)}
  .u .grid button:hover,.u .rows button:hover{background:var(--surface)}
}
@media (min-width:720px){
  .u.win .rail button{height:62px;flex-direction:column;gap:6px}
  .win .rail button::before{content:attr(aria-label);order:2;font-size:11.5px;line-height:1.1}
  .win .body{padding:28px 32px 0}
  .win .io{grid-template-columns:minmax(0,1fr) 132px;column-gap:28px}
  .win .inrow{height:56px}.u.win .inrow input{font-size:34px;height:55px}.u.win .inrow input::placeholder{font-size:20px}
  .u.win .unit{height:56px;font-size:20px}
  .win .cap{font-size:14px}
  .u.win .res{--max:104px;--room:min(100vw,960px) - 226px;height:112px}
  .win .side .unit:last-child{margin-top:28px}
  .win .rwide{display:block}.win .rslim{display:none}
  .rows{grid-template-columns:repeat(2,minmax(0,1fr))}
  .scrim{align-items:center}.sheet{border:1px solid var(--muted)}
}
@media (prefers-reduced-motion:reduce){.sheet{animation:none}}
`;
