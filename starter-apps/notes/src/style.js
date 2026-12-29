// Colours come from the OS (--bg --surface --fg --muted --accent --line); --off is a stronger line mixed from them.
const VARS = `--off:color-mix(in srgb,var(--muted) 45%,var(--line));--mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace`;
const PG = `.pg{display:block;flex:none;height:7px;width:calc(var(--n)*11px);background:linear-gradient(90deg,var(--accent) calc(var(--d)/var(--n)*100%),var(--off) 0);-webkit-mask:repeating-linear-gradient(90deg,#000 0 9px,transparent 9px 11px);mask:repeating-linear-gradient(90deg,#000 0 9px,transparent 9px 11px)}
.ck{stroke-dasharray:14;animation:ck .22s ease-out both}@keyframes ck{from{stroke-dashoffset:14}to{stroke-dashoffset:0}}
@media(prefers-reduced-motion:reduce){.ck{animation:none}}`;
const reset = (r) => `${r} *{box-sizing:border-box;margin:0}
${r} button{font:inherit;color:inherit;background:none;border:0;padding:0;min-height:0;border-radius:0;box-shadow:none;cursor:pointer;text-align:left;-webkit-tap-highlight-color:transparent}
${r} svg{fill:none;stroke:currentColor;stroke-width:1.6;display:block;flex:none}`;

export const CSS = `.nt{${VARS};min-height:100vh;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,-apple-system,sans-serif;box-sizing:border-box}
${reset('.nt')}
.nt button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.nt button:active{opacity:.75}
${PG}
.side{padding:max(16px,env(safe-area-inset-top)) 0 24px;min-width:0}
.hd{display:flex;align-items:center;justify-content:space-between;padding:0 16px 12px}
.hd h1{flex:1;font:600 22px/1.8 var(--mono);letter-spacing:-.02em}
.nt .new{display:flex;gap:6px;align-items:center;min-height:42px;padding:0 14px 0 10px;border-radius:6px;background:var(--accent);color:var(--bg);font-weight:600}
.nt .new:focus-visible{outline-color:var(--fg);outline-offset:2px}
.sr{display:flex;align-items:center;gap:10px;margin:0 16px;padding:0 0 0 12px;height:44px;border:1px solid var(--line);border-radius:6px;background:var(--surface);color:var(--muted)}
.sr:focus-within,.sr.on{border-color:var(--accent)}
.nt .sr input{flex:1;min-width:0;width:auto;height:100%;min-height:0;border:0;border-radius:0;background:none;box-shadow:none;color:var(--fg);font:16px system-ui,sans-serif;outline:0;padding:0;margin:0}
.nt .cl{width:44px;height:42px;display:grid;place-items:center}
.tags{display:flex;gap:6px;padding:12px 16px 6px;overflow-x:auto;scrollbar-width:none}
.tags::-webkit-scrollbar,.tools::-webkit-scrollbar{display:none}
.nt .tg{font:13px var(--mono);padding:0 10px;min-height:36px;border-radius:6px;border:1px solid var(--line);color:var(--muted);white-space:nowrap;flex:none}
.nt .tg:hover{color:var(--fg)}
.nt .tg.on{color:var(--accent);border-color:var(--accent)}
.sec{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--muted);padding:14px 16px 8px}
.nt .it{display:block;width:100%;padding:12px 16px;border-top:1px solid var(--line)}
.nt .it:hover,.nt .it.on{background:var(--surface)}
.tt{display:block;font-weight:600;font-size:16px;overflow-wrap:anywhere}
.sn{display:block;color:var(--muted);font-size:14px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sn.wr{white-space:normal;overflow-wrap:anywhere}
.mt{display:flex;gap:10px;align-items:center;font:12px var(--mono);color:var(--muted);margin-top:6px}
.mt .tn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.w{margin-left:auto;white-space:nowrap}
.ct{color:var(--fg)}
.hl{color:var(--fg);background:color-mix(in srgb,var(--accent) 32%,transparent);border-radius:2px;padding:0 2px;margin:0 -2px}
.del{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:8px 6px 8px 16px;border-top:1px dashed var(--off);color:var(--muted);font-size:14px;overflow-wrap:anywhere}
.nt .un{min-height:44px;padding:0 12px;color:var(--accent);font-weight:600;flex:none}
.none{padding:20px 16px;color:var(--muted)}
.none .tt{color:var(--fg);margin-bottom:2px}
.none .un{margin-left:-12px}
.msg{padding:10px 16px;border-left:3px solid var(--accent);background:var(--surface);color:var(--fg);font-size:14px}
.blank{padding:72px 48px}
.nt .start{display:grid;grid-template-columns:36px 1fr;width:100%;max-width:640px;font:600 28px/1.3 var(--mono);letter-spacing:-.03em;color:var(--muted)}
.nt .start:hover{color:var(--fg)}
.start .h{color:var(--accent)}
.keys{margin:28px 0 0 36px;color:var(--muted);font-size:14px;display:grid;grid-template-columns:64px 1fr;row-gap:8px}
.keys .kb{font:13px/1.6 var(--mono);color:var(--fg)}
.main{min-width:0}
.bar{display:flex;align-items:center;gap:4px;padding:max(8px,env(safe-area-inset-top)) 8px 8px;border-bottom:1px solid var(--line);position:sticky;top:0;background:var(--bg);z-index:2}
.nt .ib{width:44px;height:44px;display:grid;place-items:center;border-radius:6px;color:var(--muted);flex:none}
.nt .ib:hover{color:var(--fg);background:var(--surface)}
.nt .ib.on{color:var(--accent)}
.sg{display:flex;border:1px solid var(--line);border-radius:6px;overflow:hidden;margin-left:4px}
.nt .sg button{min-height:38px;padding:0 14px;color:var(--muted);font-size:14px}
.nt .sg .on{background:var(--line);color:var(--fg);font-weight:600}
.sp{flex:1}
.doc{max-width:720px;padding:24px 16px 64px;overflow-wrap:anywhere}
.ln{display:grid;grid-template-columns:34px minmax(0,1fr);align-items:baseline}
.gt{font:14px var(--mono);color:var(--muted)}
.doc h1,.pv h1{font:600 28px/1.25 var(--mono);letter-spacing:-.03em}
.pv h1{font-size:26px;margin-bottom:8px}
.doc h2,.pv h2{font:600 18px/1.4 var(--mono);letter-spacing:-.02em}
.doc h3,.pv h3{font:600 16px/1.4 var(--mono)}
.meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;font:13px var(--mono);color:var(--muted);margin:6px 0 14px 34px}
.nt .meta button{min-height:28px}
.nt .meta button:hover{color:var(--fg)}
.doc p{font-size:16px;white-space:pre-line}
.pv p{white-space:pre-line}
.gp{margin-top:12px}
.s2{margin-top:28px;margin-bottom:6px}
.hh{display:flex;align-items:center;gap:4px 10px;flex-wrap:wrap}
.hh .ct,.meta .ct{font:13px var(--mono)}
.ic{font:14px var(--mono);background:var(--surface);padding:2px 5px;border-radius:4px}
.b{font-weight:700}.i{font-style:italic}.st{text-decoration:line-through}
.lk{text-decoration:underline;text-decoration-color:var(--accent);text-underline-offset:3px}
.nt button.lk{display:inline;text-align:left}
.lk.wk{color:var(--accent);cursor:pointer;border-radius:2px}
.lk.wk.no{color:var(--muted);text-decoration-style:dashed;text-decoration-color:var(--off)}
.lk.wk:hover{text-decoration-thickness:2px}
.lk.wk:focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.bl{margin:40px 0 0 34px;border-top:1px solid var(--line)}
.bl .sec{padding:14px 0 6px}
.doc .bl .hint{margin:0;font-size:14px}
.nt .bl .it{width:calc(100% + 24px);margin:0 -12px;padding:10px 12px;border-top:0;border-radius:6px}
.nt .op{display:flex;align-items:center;gap:10px;width:100%;min-height:44px;padding:8px 12px;border-radius:6px;color:var(--fg)}
.nt .op:hover,.nt .op.on{background:var(--line)}
.op .nm{flex:1;min-width:0;overflow-wrap:anywhere}
.op .w{font:12px var(--mono);color:var(--muted)}
.nt .op.mk{color:var(--muted)}.op.mk b{color:var(--fg);font-weight:600}
.qs{position:fixed;inset:0;z-index:10;display:flex;justify-content:center;align-items:flex-start;padding:12vh 16px 16px}
.nt .qb{position:absolute;inset:0;width:100%;height:100%;background:rgba(5,6,8,.62);cursor:default}
.nt .qb:active{opacity:1}
.qp{position:relative;width:100%;max-width:520px;max-height:60vh;overflow-y:auto;padding:8px;border:1px solid var(--off);border-radius:10px;background:var(--surface);animation:qp .14s ease-out}
.qp .sr{margin:0 0 6px;background:var(--bg)}
.qp .hint{margin:0;padding:8px 12px;font-size:14px}
@keyframes qp{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.qp{animation:none}}
.nt .lk[data-copied],.nt .cp[data-copied],.nt .ib[data-copied]{color:var(--accent)}
.tr{display:flex;align-items:center}
.nt .tk{display:grid;grid-template-columns:34px minmax(0,1fr);align-items:center;flex:1;min-width:0;min-height:44px;padding:4px 0;font-size:16px;border-radius:6px}
.nt .tk:hover{background:var(--surface)}
.nt .tk .kx{min-height:44px;display:flex;align-items:center}
.tk.on svg{color:var(--accent)}
.tk.on .x{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--off)}
.pv .tk{grid-template-columns:32px minmax(0,1fr);min-height:40px;font-size:15px}
.qt{color:var(--muted)}
.hr{height:1px;background:var(--line);margin:20px 0 20px 34px}
.tb{overflow-x:auto;margin:12px 0 12px 34px}
.pv .hr,.pv .tb{margin-left:0}
.nt .tb table{border-collapse:collapse;font-size:14px;width:auto}
.nt .tb th,.nt .tb td{border:1px solid var(--line);padding:6px 10px;text-align:left;overflow-wrap:normal;color:var(--fg);background:none}
.nt .tb th{font-weight:600;background:var(--surface)}
.code{margin:10px 0;background:var(--surface);border:1px solid var(--line);border-radius:6px;overflow:hidden;overflow-wrap:normal}
.ch{display:flex;align-items:center;justify-content:space-between;padding-left:14px;border-bottom:1px solid var(--line);font:13px var(--mono);color:var(--muted)}
.nt .cp{display:flex;gap:6px;align-items:center;min-height:40px;padding:0 14px;color:var(--fg)}
.cb{padding:12px 14px;overflow-x:auto;font:13px/1.7 var(--mono);white-space:pre;tab-size:4}
.cb>div{min-height:1.7em}
.c1{color:var(--muted)}.c2{color:var(--accent)}.c3{color:color-mix(in srgb,var(--accent) 50%,var(--muted))}.c4{color:color-mix(in srgb,var(--accent) 45%,var(--fg))}
.hint{color:var(--muted);font-size:15px;margin-top:12px}
.sv{font-size:13px;color:var(--muted);padding-right:8px}
.tools{display:flex;align-items:center;padding:2px 8px;border-bottom:1px solid var(--line);overflow-x:auto;scrollbar-width:none}
.tools .dv{width:1px;height:20px;background:var(--line);margin:0 6px;flex:none}
.nt .tl{font:13px var(--mono);min-height:44px;padding:0 8px;color:var(--muted);white-space:nowrap;flex:none}
.nt .tl:hover,.nt .tl.on{color:var(--accent)}
.tf{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--line);background:var(--surface);position:sticky;top:0;z-index:3}
.nt.ed{display:flex;flex-direction:column}
.cols{flex:1;display:grid;grid-template-columns:minmax(0,1fr)}
.nt .tf input{flex:0 1 200px;width:200px;min-width:120px;height:40px;min-height:0;margin:0;padding:0 12px;border:1px solid var(--off);border-radius:6px;background:var(--bg);box-shadow:none;color:var(--fg);font:16px var(--mono);outline:0}
.nt .tf input:focus{border-color:var(--accent)}
.nt .bt{min-height:40px;padding:0 14px;border-radius:6px;border:1px solid var(--off);font-size:14px;font-weight:600}
.nt .bt.y{background:var(--accent);border-color:var(--accent);color:var(--bg)}
.tf .e{flex-basis:100%;font-size:13px;font-weight:600;color:var(--fg)}
.src{--lh:26px;position:relative;padding:16px 16px 96px 0;font:16px/var(--lh) var(--mono);min-width:0;tab-size:4}
.l{display:grid;grid-template-columns:42px minmax(0,1fr)}
.l .n{color:var(--muted);font-size:12px;line-height:var(--lh);text-align:right;padding-right:14px;user-select:none}
.l .v{white-space:pre-wrap;overflow-wrap:anywhere;min-height:var(--lh)}
.l.cur{background:var(--surface);margin-right:-16px;padding-right:16px}
.l.cur .n{color:var(--accent)}
.l.lm{position:relative}
.src.lo{padding-bottom:280px}
.ac{position:absolute;z-index:1;top:calc(100% + 4px);left:42px;width:min(360px,calc(100% - 58px));padding:4px;border:1px solid var(--off);border-radius:8px;background:var(--surface);font:15px/1.4 system-ui,-apple-system,sans-serif}
.m{color:var(--accent)}.hx{font-weight:700}.dn{color:var(--muted)}
.nt .src textarea{position:absolute;inset:0;display:block;width:100%;height:100%;min-height:0;max-width:none;margin:0;padding:16px 16px 96px 42px;border:0;border-radius:0;outline:0;box-shadow:none;background:none;color:transparent;-webkit-text-fill-color:transparent;caret-color:var(--accent);font:inherit;letter-spacing:inherit;tab-size:4;white-space:pre-wrap;overflow-wrap:anywhere;resize:none;overflow:hidden}
.nt .src textarea::placeholder{color:var(--muted);-webkit-text-fill-color:var(--muted);opacity:1}
.nt .src textarea::selection{background:color-mix(in srgb,var(--accent) 28%,transparent)}
@supports(-webkit-touch-callout:none){.nt .src textarea{left:-3px;width:calc(100% + 6px)}}
.pv{padding:20px 32px 64px;min-width:0;overflow-wrap:anywhere}
.pv .lb{font-size:13px;color:var(--muted);margin-bottom:16px}
.nt.em{display:flex;flex-direction:column}
.em .hd{padding:max(16px,env(safe-area-inset-top)) 20px 12px}
.mid{flex:1;display:flex;align-items:center;justify-content:center;padding:16px 20px 64px}
.nt .ds-empty{width:100%;max-width:440px;text-align:left;display:block;padding:0;background:none;border:0;color:var(--fg)}
.nt .ds-empty-ic{color:var(--accent);width:56px;height:56px;margin:0 0 20px;opacity:1;background:none;display:block}
.nt .ds-empty h2{font:600 26px/1.25 var(--mono);letter-spacing:-.03em;margin-bottom:8px}
.nt .ds-empty p{color:var(--muted);font-size:16px}
.demo{margin:24px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.dr{display:grid;grid-template-columns:72px 1fr;align-items:center;min-height:48px}
.dr+.dr{border-top:1px solid var(--line)}
.dl{font-size:13px;color:var(--muted)}
.ds{font:14px var(--mono)}
.out{display:flex;gap:10px;align-items:center}
.act{display:flex;flex-wrap:wrap;gap:10px;margin-bottom:24px}
.nt .p,.nt .g{min-height:46px;padding:0 18px;border-radius:6px;font-weight:600;width:auto}
.nt .p{background:var(--accent);color:var(--bg)}
.nt .p:focus-visible,.nt .g:focus-visible{outline-offset:2px}
.nt .g{border:1px solid var(--off);color:var(--fg)}
.nt .ds-empty .hint{font-size:14px;margin:0}
.em .del{border:1px dashed var(--off);border-radius:6px;margin-bottom:24px}
@media(min-width:820px){.nt.two{display:grid;grid-template-columns:340px minmax(0,1fr)}
.side{border-right:1px solid var(--line);position:sticky;top:0;height:100vh;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--line) transparent}
.mb{display:none!important}.bar{padding:12px 24px}.doc{padding:36px 40px 64px}
.ed .bar{padding:12px 16px}.tools{padding:2px 16px}
.cols{grid-template-columns:minmax(0,1fr) minmax(0,1fr)}
.src{--lh:24px;font-size:14px;border-right:1px solid var(--line)}}
@media(max-width:819px){.qs{padding:max(10px,env(safe-area-inset-top)) 10px 10px}.qp{max-height:46vh}.dk{display:none!important}.nt .it.on{background:none}
.nt.two{display:flex;flex-direction:column}.two>.main{flex:1 0 auto;width:100%}
.nt .side.dk{display:block!important;order:1;padding:0 0 max(16px,env(safe-area-inset-bottom))}
.nt .side.dk>:not(.hd),.nt .side.dk>.hd>:not(.new){display:none}
.side.dk>.hd{justify-content:flex-end;padding:0 16px}}`;

export const WCSS = `.wg{${VARS};width:100%;height:100%;box-sizing:border-box;overflow:hidden;background:var(--bg);border-radius:20px;padding:14px 16px;color:var(--fg);font:15px/1.4 system-ui,-apple-system,sans-serif}
${reset('.wg')}
.wg button:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
${PG}
.wg .wh{display:flex;align-items:center;gap:10px;width:100%;height:50px;padding-bottom:10px;border-bottom:1px solid var(--line);margin-bottom:4px;cursor:pointer}
.wh .t{font:600 17px var(--mono);letter-spacing:-.02em;flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ct{font:13px var(--mono);flex:none}
.r{display:flex;align-items:center;min-width:0}
.wg .bx{width:44px;height:44px;margin-left:-11px;display:grid;place-items:center;flex:none}
.wg .tx{flex:1;min-width:0;height:44px;line-height:44px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.on .bx{color:var(--accent)}
.on .tx{color:var(--muted);text-decoration:line-through;text-decoration-color:var(--off)}
.wg .mo{height:44px;color:var(--muted);font-size:14px;width:100%}
.sm{display:flex;flex-direction:column}
.wg .sh{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;flex:none}
.sm .nx{font-size:13px;color:var(--muted);margin-top:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;flex:none}
.wg .nt2{font-weight:600;line-height:1.3;width:100%;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.sm .r{margin:auto 0 -8px}
.sm .dl{font-size:14px;color:var(--muted)}
.bd{overflow:hidden;color:var(--fg);padding-top:6px;cursor:pointer}
.bd div{line-height:22px;overflow:hidden;text-overflow:ellipsis;white-space:pre-wrap;overflow-wrap:anywhere}
.bd .cd{font:13px/22px var(--mono);color:var(--muted);white-space:pre}
.bd .hx{font-weight:600}
.one{display:flex;align-items:center;gap:10px;padding:0 14px;cursor:pointer}
.one .t{font:600 15px var(--mono);flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.nil{display:flex;flex-direction:column;justify-content:center;gap:4px;cursor:pointer}
.nil svg{color:var(--accent);margin-bottom:8px}
.nil b{font:600 17px/1.3 var(--mono);letter-spacing:-.02em}
.nil span{color:var(--muted);font-size:14px}`;
