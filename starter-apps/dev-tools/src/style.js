export const CSS = `
.app{--mono:ui-monospace,'SF Mono','Cascadia Mono',Menlo,Consolas,monospace;display:grid;grid-template-columns:264px minmax(0,1fr);min-height:100vh;background:var(--bg);color:var(--fg);font-size:var(--ds-fs-md)}
.logo rect{fill:var(--surface);stroke:var(--line)}.logo path{stroke:var(--accent)}.ds-empty-ic{color:var(--accent)}
.app *{box-sizing:border-box}.app p,.app h1{margin:0}
.app button,.app .go{font:inherit;cursor:pointer;box-shadow:none;position:relative;z-index:1;transform:none;transition:none;animation:none}
.app button:focus-visible,.app input:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.app button:active,.app .go:active{opacity:.7}
.side{position:sticky;top:0;z-index:0;height:100vh;overflow-y:auto;display:flex;flex-direction:column;gap:var(--ds-s3);padding:var(--ds-s4) var(--ds-s3);border-right:1px solid var(--line)}
.brand{display:flex;align-items:center;gap:var(--ds-s2);padding:0 var(--ds-s2);font:600 var(--ds-fs-lg) var(--mono)}
.app .find{width:100%;height:38px;flex:none;padding:0 12px;background:var(--surface);border:1px solid var(--line);border-radius:4px;color:var(--fg);font:var(--ds-fs-sm) var(--mono)}
.find::placeholder,.app textarea::placeholder,.app input.v::placeholder{color:var(--muted);opacity:1}
.nav{display:flex;flex-direction:column;gap:2px}
.app .tool{display:flex;align-items:center;justify-content:flex-start;gap:12px;width:100%;min-height:38px;padding:0 var(--ds-s2);background:none;border:0;border-radius:4px;color:var(--fg);text-align:left}
.app .tool:hover{background:var(--surface)}.app .tool.on{background:var(--accent);color:var(--bg);font-weight:600}
.g{width:34px;flex:none;font:600 13px var(--mono);color:var(--accent)}.on .g{color:var(--bg)}
.last{margin-left:auto;font-size:var(--ds-fs-xs)}
.none{display:flex;flex-direction:column;align-items:flex-start;gap:var(--ds-s2);padding:var(--ds-s2);color:var(--muted);font-size:var(--ds-fs-sm);overflow-wrap:anywhere}
.app .local{margin-top:auto;padding:0 var(--ds-s2);font-size:var(--ds-fs-xs);color:var(--muted)}
.work{display:flex;flex-direction:column;gap:var(--ds-s4);padding:var(--ds-s5);min-width:0;position:relative;z-index:1}
.work.narrow{max-width:1020px}
.head{display:flex;flex-wrap:wrap;align-items:center;gap:var(--ds-s3)}.app .head h1{font:600 var(--ds-fs-xl) var(--mono);letter-spacing:0}
.acts{display:flex;flex-wrap:wrap;align-items:center;gap:var(--ds-s2);margin-left:auto}
.app .seg{display:flex;border:1px solid var(--line);border-radius:4px;overflow:hidden}
.app .seg button,.app .b{min-height:36px;padding:0 14px;background:none;border:0;border-radius:0;color:var(--muted);font-size:var(--ds-fs-sm);font-weight:400}
.app .seg button:focus-visible{outline-offset:-2px}
.app .seg .sel{background:var(--surface);color:var(--accent);font-weight:600}
.app .b{border:1px solid var(--line);border-radius:4px;color:var(--fg)}.app .b:hover{border-color:var(--muted)}
.app .go{display:inline-flex;align-items:center}
.app .ds-btn-primary{min-height:40px;padding:0 18px;border:0;border-radius:4px;background:var(--accent);color:var(--bg);font-weight:600}
.app .acts .ds-btn-primary{min-height:36px;padding:0 16px;font-size:var(--ds-fs-sm)}
.app .cp{min-height:36px;padding:0 4px;background:none;border:0;color:var(--accent);font-size:var(--ds-fs-sm);font-weight:600}.app .cp[data-copied]{color:var(--fg)}
.panes{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);flex:1;border:1px solid var(--line);border-radius:6px;overflow:hidden}
.panes.jwt{grid-template-columns:minmax(0,2fr) minmax(0,3fr)}.panes.diff{flex:none}
.pane{display:flex;flex-direction:column;min-width:0;min-height:340px}.pane+.pane{border-left:1px solid var(--line);background:var(--surface)}
.diff .pane{min-height:150px}.diff .pane+.pane{background:none}.panes.diff .out{grid-column:1/-1;border-left:0;border-top:1px solid var(--line);background:var(--surface)}
.pane:focus-within .ph:first-child{color:var(--fg)}
.ph{display:flex;align-items:center;justify-content:space-between;gap:var(--ds-s2);min-height:44px;padding:0 var(--ds-s3);color:var(--muted);font-size:var(--ds-fs-sm)}
.code,.ed{font:14px/24px var(--mono)}
.code{counter-reset:n;padding:var(--ds-s2) 0 var(--ds-s4)}
.l{position:relative;min-height:24px;padding:0 var(--ds-s3) 0 52px;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;tab-size:4}
.l::before{counter-increment:n;content:counter(n);position:absolute;left:0;width:36px;text-align:right;color:var(--muted)}
.ed{position:relative;z-index:0;overflow:hidden;display:grid;flex:1;min-width:0}.ed>*{grid-area:1/1;min-width:0}
.mir{counter-reset:n;padding:var(--ds-s2) 0 var(--ds-s4);color:transparent;pointer-events:none}
.app .ed textarea{position:relative;display:block;width:100%;height:100%;min-height:0;margin:0;padding:var(--ds-s2) var(--ds-s3) var(--ds-s4) 52px;background:none;border:0;border-radius:0;box-shadow:none;outline:0;resize:none;overflow:hidden;color:var(--fg);caret-color:var(--accent);font:inherit;letter-spacing:0;white-space:pre-wrap;overflow-wrap:anywhere;word-break:normal;tab-size:4}
.app .ed.plain textarea{padding-left:var(--ds-s3)}.plain .l{padding-left:var(--ds-s3)}.plain .l::before,.flat .l::before{content:none}
.app .ed.flat textarea{padding:0}.flat .mir{padding:0}.flat .l{padding:0}
.app .ed.mt textarea{padding-left:calc(var(--ds-s3) + 16px)}
.cur{position:absolute;left:var(--ds-s3);top:calc(var(--ds-s2) + 3px);width:8px;height:17px;background:var(--accent)}.ed:focus-within .cur{visibility:hidden}
.app .ed.paint textarea{color:transparent}.app .ed.paint textarea::selection{background:color-mix(in srgb,var(--accent) 35%,transparent)}.paint .mir{color:var(--fg)}
.app .ed.big textarea,.app .bigout{height:65vh;overflow:auto;padding:var(--ds-s2) var(--ds-s3)}
.app .bigout{display:block;width:100%;background:none;border:0;border-radius:0;color:var(--fg);font:14px/24px var(--mono);resize:none;white-space:pre-wrap;overflow-wrap:anywhere}
.l.x{background:color-mix(in srgb,var(--accent) 16%,transparent)}.l.x.fl{animation:flash .9s ease-out}.l.x::before{color:var(--fg);font-weight:600}.hit{background:color-mix(in srgb,var(--accent) 40%,transparent);box-shadow:inset 0 -2px 0 var(--accent)}
@keyframes flash{0%{background:color-mix(in srgb,var(--accent) 45%,transparent)}100%{background:color-mix(in srgb,var(--accent) 16%,transparent)}}
.app .jump{position:absolute;left:0;top:0;width:1px;height:20px;min-height:0;margin:0;opacity:0;scroll-margin:40vh 0;pointer-events:none}
.s,.h{color:color-mix(in srgb,var(--accent) 45%,var(--fg))}.n,.p{color:var(--accent)}.sg{color:var(--muted)}
.err{display:flex;flex-direction:column;align-items:flex-start;gap:var(--ds-s3);padding:var(--ds-s3);overflow-wrap:anywhere}.box .err{background:var(--surface);border-top:1px solid var(--line)}.box>.err:first-child{border-top:0}
.et{font:600 var(--ds-fs-lg) var(--mono);color:var(--fg)}.ew{font:600 var(--ds-fs-md) var(--mono)}
.snip{width:100%;padding:var(--ds-s3);background:var(--bg);border-radius:4px;font:14px/1.7 var(--mono);white-space:pre;overflow-x:auto}.car{color:var(--accent)}
.stat{display:flex;flex-wrap:wrap;gap:var(--ds-s3);font:var(--ds-fs-sm) var(--mono);color:var(--muted)}
.ok,.plus{color:var(--accent)}.no,.minus{color:var(--fg)}.ok,.no{font-weight:600}
.app .ds-empty{margin:auto;padding:var(--ds-s5);display:flex;flex-direction:column;align-items:center;gap:var(--ds-s3);text-align:center;color:var(--fg)}.app .ds-empty p{max-width:34ch}
.app .box .ds-empty{border-top:1px solid var(--line);background:var(--surface);padding:var(--ds-s6) var(--ds-s4)}.app .box>.ds-empty:first-child{border-top:0}
.eg{font:600 30px/1 var(--mono);color:var(--accent)}
.exp{padding:var(--ds-s4) var(--ds-s3);border-bottom:1px solid var(--line)}.app .exp .big{font:600 var(--ds-fs-xl) var(--mono)}.app .exp .when{margin-top:6px;font:var(--ds-fs-sm) var(--mono)}.exp .when+.when{color:var(--muted)}
.part{border-bottom:1px solid var(--line);padding-bottom:var(--ds-s3)}.pre{padding:0 var(--ds-s3);font:14px/1.7 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
.app .note{padding:var(--ds-s3);font-size:var(--ds-fs-sm);line-height:1.5}.box .note{background:var(--surface);color:var(--muted)}.nb{font-weight:600;color:var(--accent)}
.d{display:grid;grid-template-columns:36px 36px 28px minmax(0,1fr);min-height:24px;padding:2px var(--ds-s3) 2px 0;white-space:pre-wrap;overflow-wrap:anywhere}.d .ln{text-align:right;color:var(--muted)}.d .m{text-align:center;font-weight:600}
.add{background:color-mix(in srgb,var(--accent) 18%,transparent)}.add .m{color:var(--accent)}.del{background:color-mix(in srgb,var(--muted) 18%,transparent)}.del .m{color:var(--fg)}
.box{flex:none;border:1px solid var(--line);border-radius:6px;overflow:hidden}
.r{display:grid;grid-template-columns:150px minmax(0,1fr) auto;align-items:center;gap:var(--ds-s3);min-height:48px;padding:6px var(--ds-s3);background:var(--surface)}
.r+.r,.app .q{border-top:1px solid var(--line)}.r.in{background:var(--bg)}.r.in:focus-within{box-shadow:inset 2px 0 0 var(--accent)}.r.wide .ed{grid-column:2/-1}
.k{color:var(--muted);font-size:var(--ds-fs-sm)}.v{font:14px/24px var(--mono);overflow-wrap:anywhere;white-space:pre-wrap}
.app input.v{width:100%;height:36px;min-height:0;padding:0;background:none;border:0;border-radius:0;box-shadow:none;outline:0;color:var(--fg);caret-color:var(--accent)}
.cnt{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:var(--ds-fs-sm)}.app .cnt input{width:72px;height:36px;min-height:0;padding:0 10px;background:var(--surface);border:1px solid var(--line);border-radius:4px;color:var(--fg);font:14px var(--mono)}
.r.u{grid-template-columns:minmax(0,1fr) auto}
.app .q{width:100%;border-collapse:collapse;background:var(--surface);font:14px var(--mono)}.app .q th,.app .q td{padding:10px var(--ds-s3);text-align:left;border-top:1px solid var(--line);overflow-wrap:anywhere;white-space:pre-wrap}.app .q th{width:182px;color:var(--muted);font:var(--ds-fs-sm) system-ui,sans-serif}.app .q th+th{width:auto}.app .q td:first-child{color:var(--accent)}
.tip{color:var(--muted);font-size:var(--ds-fs-sm)}
.app .back{display:none}
@media(max-width:760px){
.app{display:block}.app.tooling .side,.app.home .work{display:none}
.side{position:static;height:auto;min-height:100vh;border:0;padding:var(--ds-s4)}.app .find{height:46px;font-size:16px}
.app .tool{min-height:50px;border-bottom:1px solid var(--line);border-radius:0}.app .tool.on{background:none;color:var(--fg);font-weight:400}.on .g,.last{color:var(--accent)}
.work{min-height:100vh;padding:var(--ds-s4);gap:var(--ds-s3)}
.app .back{display:block;min-width:44px;min-height:44px;padding:0;background:none;border:0;color:var(--accent);text-align:left}
.acts{width:100%;margin:0}.app .seg{flex:1 1 100%}.app .seg button{flex:1;min-height:44px}.app .b{flex:1;min-height:44px;white-space:nowrap}.app .err .b,.app .none .b{flex:none}
.app .cp,.app .ds-btn-primary,.app .acts .ds-btn-primary,.app .cnt input{min-height:44px}
.panes,.panes.jwt{grid-template-columns:minmax(0,1fr);flex:none}.pane{min-height:0}.pane .ed{min-height:120px}.diff .pane{min-height:0}.pane+.pane{border-left:0;border-top:1px solid var(--line)}
.ed,.app input.v,.app .cnt input{font-size:16px}
.r{grid-template-columns:minmax(0,1fr) auto;gap:0 var(--ds-s3)}.r .k{grid-column:1/-1;padding-top:4px}.r.wide .ed{grid-column:1/-1;padding-bottom:6px}.app .q th{width:38%}
}
.tile{--mono:ui-monospace,'SF Mono','Cascadia Mono',Menlo,Consolas,monospace;width:100%;height:100%;min-height:0;box-sizing:border-box;overflow:hidden;display:flex;flex-direction:column;gap:8px;padding:12px;background:var(--bg);color:var(--fg)}
.tile *{box-sizing:border-box}.tile .brand{padding:0;font-size:15px;white-space:nowrap}.tile.mini{align-items:center;justify-content:center;padding:4px;cursor:pointer}
.tg{flex:1;min-height:0;display:grid;grid-template-columns:repeat(5,minmax(0,1fr));grid-auto-rows:minmax(0,1fr);gap:6px}
.tc{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-width:0;background:var(--surface);border:1px solid var(--line);border-radius:4px;cursor:pointer;font-size:12px;line-height:1.2}.tc:hover{border-color:var(--accent)}.tc .g{width:auto}
@media(prefers-reduced-motion:reduce){.app *,.app{animation:none!important}}
`;
