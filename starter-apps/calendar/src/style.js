// Mọi màu đều suy ra từ biến theme của OS. --mark/--soft pha thêm --fg để chữ vẫn đủ
// tương phản khi skin có màu nhấn hoặc màu phụ quá gần màu nền.
export const CSS = `
.lich{--mark:color-mix(in oklab,var(--accent) 58%,var(--fg));--soft:color-mix(in oklab,var(--muted) 55%,var(--fg));
  width:100%;height:100%;box-sizing:border-box;overflow:hidden;padding:10px 12px;margin:0;
  display:flex;align-items:center;justify-content:center;background:var(--surface);color:var(--fg)}
.lich *{box-sizing:border-box}
.cal{width:100%;height:100%;max-width:460px;max-height:460px;min-height:0;display:flex;flex-direction:column}
.top{flex:none;display:flex;align-items:center;height:38px}
.name{flex:1;min-width:0;display:flex}
.lich h2{margin:0;padding:0 0 0 6px;font-size:21px;line-height:38px;font-weight:700;color:var(--fg);
  min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lich button,.lich button:hover,.lich button:active{position:relative;margin:0;border:0;background:transparent;box-shadow:none;color:var(--fg);
  font-family:inherit;text-transform:none;min-width:0;min-height:0;cursor:pointer}
.lich button.back{display:flex;align-items:center;gap:8px;height:38px;padding:0 6px}
.lich button.back h2{padding:0}
.lich button.nav{flex:none;width:42px;height:38px;padding:0;display:flex;align-items:center;justify-content:center}
.lich button:hover svg,.lich button:active svg{stroke:var(--mark)}
.lich button:active{opacity:.6}
.lich button:disabled{opacity:.3;cursor:default}
.lich button:focus-visible{outline:2px solid var(--mark);outline-offset:-3px}
.lich svg{display:block;flex:none;fill:none;stroke:var(--fg);stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.lich .back svg{stroke:var(--soft)}
.say{position:absolute;inset:0;overflow:hidden;opacity:0;font-size:12px}
.sub{flex:none;margin:0;padding:0 6px;font-size:12px;line-height:16px;color:var(--soft);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wk,.grid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr))}
.wk{flex:none;margin-top:8px;padding-bottom:5px;border-bottom:1px solid var(--line);
  font-size:12px;line-height:15px;font-weight:600;color:var(--soft);text-align:center}
.grid{flex:1;min-height:0;padding-top:4px;grid-auto-rows:minmax(0,1fr);animation:show .18s ease-out}
.d{min-width:0;min-height:0;width:100%;height:100%;max-width:50px;max-height:46px;place-self:center;
  display:flex;flex-direction:column;align-items:center;justify-content:center;border-radius:var(--ds-r1,0);
  font-variant-numeric:tabular-nums;white-space:nowrap}
.n{font-size:17px;line-height:20px;font-weight:600;color:var(--fg)}
.a{font-size:12px;line-height:14px;font-weight:400;color:var(--soft)}
.first .a,.tet .a{color:var(--mark);font-weight:700}
.tet .n{color:var(--mark)}
.today{background:var(--accent)}
.today .n,.today .a{color:var(--bg)}
.today .n{font-weight:700}
@supports (color:color(from red xyz-d65 x y z)){
  .today .n,.today .a{color:color(from var(--accent) xyz-d65 clamp(0,(.179 - y)*10000,.9505) clamp(0,(.179 - y)*10000,1) clamp(0,(.179 - y)*10000,1.089))}
}
@media (max-width:335px){.lich h2{font-size:19px}.lich button.nav{width:38px}}
@keyframes show{from{opacity:.25}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.grid{animation:none}}
`;
