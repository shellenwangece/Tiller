// Styles of the world layer (from c34 c.css: station chips, beacons). Injected once by the world.
export const WORLD_CSS = `
.tw-root{position:absolute;inset:0;overflow:hidden;cursor:grab;touch-action:none;background:radial-gradient(ellipse 70% 65% at 50% 52%,rgba(255,255,255,.55),rgba(214,224,242,.5) 100%)}.tw-root:active{cursor:grabbing}
.tw-plate{position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none;user-select:none}
.tw-canvas{position:absolute;left:0;top:0}
.tw-labels{position:absolute;inset:0;pointer-events:none;color:#1c2233}
.tw-labels .st{position:absolute;transform:translate(-50%,-100%);background:rgba(255,255,255,.95);border-radius:8px;padding:3px 9px 3px 5px;font-weight:700;font-size:13px;white-space:nowrap;box-shadow:0 1px 0 #c5cddd,0 5px 12px rgba(28,34,51,.12);display:flex;align-items:center;gap:4px;pointer-events:auto;cursor:pointer}
.tw-labels .st em{font-style:normal;background:#2b3142;color:#fff;border-radius:6px;min-width:20px;height:20px;font:700 12px/20px inherit;text-align:center}
.tw-labels .st b{color:#2f62e0;font-weight:700}
.tw-labels .st>i{width:9px;height:9px;border-radius:3px;margin-left:3px;flex:none}
.tw-labels .st.tagged{flex-wrap:wrap;justify-content:center;row-gap:2px}.tw-labels .st p{flex-basis:100%;margin:0;display:flex;justify-content:center;gap:3px}.tw-labels .st p u{font-size:10px;line-height:14px;font-weight:600;padding:0 4px;border-radius:4px;background:#eef1f7;color:#3d465c}.tw-labels .st p u.ok{background:#e3f6ee;color:#0f6b4d}.tw-labels .st p u.warn{background:#fff1cc;color:#6b4e00}.tw-labels .st p u.bad{background:#ffe3e3;color:#a11d20}.tw-labels .st p u.busy{background:#2f62e0;color:#fff}
.tw-labels .st.off{background:rgba(255,255,255,.6);color:#5b6478;box-shadow:none;border:1px dashed #9aa4ba;font-weight:500;padding-left:8px}
.tw-labels .st u{text-decoration:none;font-size:12px;color:#5b6478}
.tw-labels .wk{position:absolute;transform:translate(-50%,-100%);display:flex;gap:4px;align-items:center;background:rgba(255,255,255,.96);border-radius:7px;padding:1px 7px 1px 4px;font-size:12px;font-weight:600;white-space:nowrap;box-shadow:0 1px 0 #c5cddd,0 3px 8px rgba(28,34,51,.18);pointer-events:auto;cursor:pointer}
.tw-labels .wk i{width:8px;height:8px;border-radius:3px;flex:none}.tw-labels .wk b{color:#2f62e0;font-weight:700}.tw-labels .wk em{font-style:normal;color:#5b6472}.tw-labels .wk.nocard b{background:#ffe7c2;color:#8a4600;border-radius:4px;padding:0 3px}.tw-labels .wk.stalled{box-shadow:0 0 0 1.5px #ec8f00}.tw-labels .wk.lost{box-shadow:0 0 0 1.5px #e0383e}
.tw-labels .beacon{position:absolute;transform:translate(-50%,-100%);display:flex;flex-direction:column;align-items:center;cursor:pointer;z-index:10;pointer-events:auto;animation:tw-hop 1.1s cubic-bezier(.3,0,.3,1) infinite alternate}
.tw-labels .beacon .tag{background:#f59a23;color:#fff;font-weight:700;font-size:14px;padding:8px 12px 8px 8px;border-radius:12px;white-space:nowrap;box-shadow:0 6px 18px rgba(240,140,26,.5),inset 0 -2px 0 rgba(0,0,0,.12);display:flex;gap:8px;align-items:center}
.tw-labels .beacon .tag i{width:18px;height:18px;border-radius:50%;background:#fff;color:#f59a23;font:700 12px/18px inherit;text-align:center;font-style:normal}
.tw-labels .beacon::after{content:"";border:7px solid transparent;border-top-color:#f59a23;margin-top:-1px}
/* floor signs, machine tags, meeting room tags (c34) */
.tw-labels .zs{position:absolute;transform:translate(-50%,-100%);background:#1c2233;color:#dfe4f0;border-radius:8px;padding:2px 8px 2px 6px;font-size:12px;font-weight:700;white-space:nowrap;display:flex;gap:6px;align-items:baseline;box-shadow:0 4px 10px rgba(20,30,60,.25)}
.tw-labels .zs b{font-weight:500;color:#aebbd6;font-size:12px}
.tw-labels .mtag{position:absolute;transform:translate(-50%,-100%);background:rgba(28,34,51,.9);color:#fff;border-radius:8px;padding:3px 8px 3px 6px;font-size:12px;font-weight:700;white-space:nowrap;display:flex;gap:5px;align-items:center}
.tw-labels .mtag i{width:12px;height:12px;border-radius:50%;background:#35d0a2;color:#1c2233;font:800 9px/12px inherit;text-align:center;font-style:normal;flex:none}.tw-labels .mtag.warn i{background:#f2c94c}.tw-labels .mtag.bad i{background:#ff5d62}.tw-labels .mtag.idle i{background:#8892a8}
.tw-labels .mtag b{font-weight:500;color:#c3cbdc}.tw-labels .mtag u{text-decoration:none;background:#3a4257;border-radius:4px;padding:0 4px;font-size:11px}.tw-labels .mtag.det{flex-wrap:wrap;width:max-content;max-width:210px;padding:2px 7px 2px 5px}.tw-labels .mtag p u.unk{width:7px;height:7px;padding:0;border-radius:50%;background:#59627a;align-self:center}.tw-labels .mtag.det p{margin:1px 0 0;gap:3px}.tw-labels .mtag p{flex-basis:100%;margin:2px 0 0;display:flex;flex-wrap:wrap;gap:3px}.tw-labels .mtag p u.warn{background:#7a5f10}.tw-labels .mtag p u.bad{background:#9b2f33}.tw-labels .mtag p u.ok{background:#1f5a49}
.tw-labels .st.meet{background:#efe9ff;box-shadow:0 0 0 1.5px #8a63e6,0 5px 12px rgba(28,34,51,.16);padding-left:8px;cursor:default}.tw-labels .st.meet b{color:#6a45d0;font-weight:500}
/* the actionable gate, release gate, floor sign colour key */
.tw-labels .st.act{box-shadow:0 0 0 2px #f59a23,0 6px 16px rgba(240,140,26,.35);background:#fff7ea}
.tw-labels .st.gate{background:#fff7ea;box-shadow:0 0 0 2px #f59a23,0 6px 16px rgba(240,140,26,.3);padding-left:9px;font-size:12px;cursor:default}.tw-labels .st.gate b{color:#c46a00}
.tw-labels .zs i{width:8px;height:8px;border-radius:2.5px;align-self:center;flex:none;box-shadow:0 0 0 1px rgba(255,255,255,.4)}
.tw-labels .st,.tw-labels .zs,.tw-labels .mtag{font-feature-settings:"tnum"}
/* labels are enlarged with the stage's scale so their text stays 10 px or more; tertiary ones go first when it gets tight */
.tw-labels>*{transform:translate(-50%,-100%) scale(var(--ls,1)) !important;transform-origin:50% 100%}
.tw-labels>.wk{transform:translate(-50%,0) scale(var(--ls,1)) !important;transform-origin:50% 0;width:max-content}
.tw-labels>.st.tagged{transform:translate(-50%,0) scale(var(--ls,1)) !important;transform-origin:50% 0}
.tw-lo .tw-labels .zs{display:none !important}
.tw-labels .st[role=button]:hover{background:#fff;box-shadow:0 1px 0 #c5cddd,0 7px 16px rgba(28,34,51,.22)}
.tw-labels [role=button]:focus-visible{outline:2px solid #2f62e0;outline-offset:2px}
@media (prefers-reduced-motion:reduce){.tw-labels .beacon{animation:none}}
.tw-labels .grp{position:absolute;background:rgba(28,34,51,.92);color:#fff;border-radius:9px;padding:4px 10px 5px 8px;font-size:12px;font-weight:700;white-space:nowrap;box-shadow:0 4px 10px rgba(20,30,60,.25)}
.tw-labels .grp strong{display:block;font-size:11px;font-weight:700;letter-spacing:.05em;color:#aebbd6;margin-bottom:2px}
.tw-labels .grp div{display:flex;gap:5px;align-items:center;line-height:1.35}
.tw-labels .grp i{width:12px;height:12px;border-radius:50%;background:#35d0a2;color:#1c2233;font:800 9px/12px inherit;text-align:center;font-style:normal;flex:none}
.tw-labels .grp .warn i{background:#f2c94c}.tw-labels .grp .bad i{background:#ff5d62}.tw-labels .grp .idle i{background:#8892a8}
/* other lines' chips: small; release steps: running lit, failed marked, passed ticked; the line's bottleneck */
.tw-labels .st.mini{font-size:11px;padding:1px 6px 1px 3px;border-radius:6px;font-weight:600}.tw-labels .st.mini>i{width:7px;height:7px}
.tw-labels .st.running{background:#2f62e0;color:#fff;box-shadow:0 0 0 3px rgba(47,98,224,.28),0 6px 16px rgba(47,98,224,.4)}.tw-labels .st.running b{color:#fff}.tw-labels .st.running em{background:#fff;color:#2f62e0}
.tw-labels .st.failed{background:#fff0f0;color:#b3261e;box-shadow:0 0 0 2px #e5484d,0 6px 16px rgba(229,72,77,.3)}.tw-labels .st.failed em{background:#e5484d}.tw-labels .st.failed::after{content:"×";font-weight:800;margin-left:2px}
.tw-labels .st.done em{background:#1fa77e}
.tw-labels .st.unknown{background:#fff9e6;color:#5c4a08;box-shadow:0 0 0 2px #d9a520,0 6px 16px rgba(217,165,32,.25)}.tw-labels .st.unknown::after{content:"?";font-weight:800;margin-left:2px}
/* the frame at the gate: the accepted cards that wait for a release */
.tw-labels .cage{position:absolute;background:#f59a23;color:#1c2233;border-radius:9px;padding:4px 11px;font-size:13px;font-weight:700;white-space:nowrap;box-shadow:0 6px 16px rgba(240,140,26,.4);pointer-events:auto;cursor:pointer}.tw-labels .cage p{margin:0;display:flex;gap:7px;align-items:baseline}.tw-labels .cage b{font-weight:600;font-size:12px}.tw-labels .cage.quiet{background:rgba(28,34,51,.92);color:#fff;box-shadow:0 4px 10px rgba(20,30,60,.25)}.tw-labels .cage small{display:block;font-size:11px;font-weight:600}
.tw-labels .st.neck::before{content:"";width:7px;height:7px;border-radius:50%;background:#e5484d;box-shadow:0 0 0 2px rgba(229,72,77,.25);order:9;margin-left:2px}
.tw-labels .st.al-red{outline:2.5px solid #e5484d;outline-offset:2px}.tw-labels .st.al-yellow{outline:2.5px solid #f2b400;outline-offset:2px}.tw-labels .st.al-blue{outline:2.5px solid #3b82f6;outline-offset:2px}
.tw-labels .mtag.al-red{outline:2.5px solid #e5484d;outline-offset:2px}.tw-labels .mtag.al-yellow{outline:2.5px solid #f2b400;outline-offset:2px}.tw-labels .mtag.al-blue{outline:2.5px solid #3b82f6;outline-offset:2px}
.tw-labels .st.sign{background:#1c2233;color:#fff;padding:3px 9px 3px 6px;font-size:12px}.tw-labels .st.sign b{color:#aebbd6;font-weight:500}.tw-labels .st.sign:hover{background:#2b3142}
.tw-labels .bench{position:absolute;background:rgba(255,255,255,.95);border-radius:6px;padding:1px 6px;font-size:11px;font-weight:600;white-space:nowrap;display:flex;gap:4px;align-items:center;box-shadow:0 1px 0 #c5cddd}
.tw-labels .bench b{font-weight:700;color:#1c2233}.tw-labels .bench span{color:#2f62e0}.tw-labels .bench s{text-decoration:none;color:#c46a00;background:#fff1dc;border-radius:4px;padding:0 4px}
.tw-labels .tray{position:absolute;background:rgba(28,34,51,.94);color:#fff;border-radius:10px;padding:5px 9px 6px;font-size:12px;white-space:nowrap;box-shadow:0 0 0 2px #f59a23,0 6px 16px rgba(20,30,60,.3);pointer-events:auto;cursor:pointer}
.tw-labels .tray strong{display:block;font-size:11px;color:#ffd28a;margin-bottom:3px}.tw-labels .tray div{display:flex;gap:4px;flex-wrap:wrap;max-width:260px}
.tw-labels .tray span{display:inline-flex;gap:3px;align-items:center;background:#2b3142;border-radius:5px;padding:1px 5px;font-weight:600}
.tw-labels .tray span i{width:11px;height:11px;border-radius:3px;border:1.5px solid #8892a8;font:800 9px/9px inherit;text-align:center;font-style:normal}.tw-labels .tray span.ok i{background:#1fa77e;border-color:#1fa77e;color:#fff}
.tw-labels .tray em{font-style:normal;font-size:10.5px;color:#aebbd6;min-width:52px}.tw-labels .tray .out span{background:transparent;border:1px dashed #8892a8;color:#c3cbdc}
.tw-labels .tray p{margin:2px 0 0;display:flex;gap:6px;align-items:center}.tw-labels .tray p>span{display:flex;gap:3px;flex-wrap:wrap;max-width:230px;background:none;padding:0}
.tw-labels .tray span.more{background:transparent;color:#ffd28a;font-weight:700}.tw-labels .tray span.ok{color:#bff0dc}.tw-labels .tray span.ok i{width:auto;height:auto;border:0;background:none;color:#35d0a2;font:800 10px/1 inherit}
.tw-labels .mtag.bay{flex-wrap:wrap;justify-content:center;width:max-content;max-width:188px;border-top:4px solid;font-size:14px;white-space:normal;text-align:center}.tw-labels .mtag.bay b{font-size:11px;flex-basis:100%}.tw-labels .mtag.bay b span,.tw-labels .mtag.bay p span{white-space:nowrap}.tw-labels .mtag.bay p{display:block;flex-basis:100%;min-width:0;margin:0;font-size:12px;font-weight:500;color:#9fc0ff}
.tw-labels .mtag.list{flex-wrap:wrap;max-width:190px;border-top:4px solid}.tw-labels .mtag.list ol{flex-basis:100%;margin:0;padding:0;list-style:none;font-weight:600}.tw-labels .mtag.list li{display:flex;gap:4px;align-items:center}.tw-labels .mtag.list s{width:8px;height:8px;border-radius:2px;flex:none;text-decoration:none}.tw-far .tw-labels .mtag.list ol{display:none}
.tw-far .tw-labels .mtag.bay{font-size:12px}.tw-far .tw-labels .mtag.bay b,.tw-far .tw-labels .mtag.bay p,.tw-far .tw-labels .rn{display:none}
.tw-labels .rn{position:absolute;background:rgba(255,255,255,.95);color:#1c2233;border-radius:5px;padding:0 5px;font-size:11px;font-weight:600;white-space:nowrap;box-shadow:0 1px 0 #c5cddd}.tw-labels .rn.busy{background:#2f62e0;color:#fff}.tw-labels .rn.off{color:#8892a8;text-decoration:line-through}.tw-labels .rn[role=button]{pointer-events:auto;cursor:pointer}
.tw-labels .mtag[role=button]{pointer-events:auto;cursor:pointer}.tw-labels .mtag.heavy i{background:#2f62e0}
/* a sign is its name alone; its readings open under the pointer. The test site's sign keeps them on its island (REQ-688) */
.tw-labels .mtag{pointer-events:auto}.tw-labels .mtag:not(.read):not(:hover):not(:focus-visible) :is(p,ol),.tw-labels .mtag:not(.heavy):not(.read):not(:hover):not(:focus-visible) b{display:none}.tw-labels .mtag:hover{z-index:5}
/* a group of services on its building: name, one state dot per service (its name on hover), the count */
.tw-labels .tw-svc{position:absolute;display:flex;gap:6px;align-items:center;background:rgba(28,34,51,.92);color:#fff;border-radius:8px;padding:3px 8px;font-size:12px;font-weight:700;white-space:nowrap;box-shadow:0 4px 10px rgba(20,30,60,.25);pointer-events:auto}
.tw-labels .tw-svc span{display:flex;gap:3px}.tw-labels .tw-svc b{font-weight:500;color:#aebbd6}
.tw-labels .tw-svc i{width:9px;height:9px;border-radius:50%;background:#8892a8;font-size:0}.tw-labels .tw-svc i.ok{background:#35d0a2}.tw-labels .tw-svc i.warn{background:#f2c94c}.tw-labels .tw-svc i.bad{background:#ff5d62}
/* each chip wears its line's colour: a ring round the step number and a foot rule */
.tw-labels .st[data-station]{border-bottom:3px solid var(--lc,transparent);padding-bottom:1px}.tw-labels .st[data-station] em{box-shadow:0 0 0 2px #fff,0 0 0 4px var(--lc,transparent);margin-left:3px;margin-right:2px}
.tw-labels .st.zero{opacity:.55;box-shadow:none;background:rgba(255,255,255,.7);transition:opacity .15s}.tw-labels .st.zero:hover{opacity:1}
/* the entrance sign: colour key of lamps, racks and places; a lamp opens its list */
.tw-labels .legend{position:absolute;width:max-content;background:rgba(28,34,51,.94);color:#dfe4f0;border-radius:10px;padding:5px 10px 6px;font-size:12.5px;white-space:nowrap;box-shadow:0 6px 16px rgba(20,30,60,.3);pointer-events:auto;display:flex;flex-direction:column;gap:3px}
.tw-labels .legend>div{display:flex;flex-wrap:wrap;gap:2px 10px;align-items:center}.tw-labels .legend em{font-style:normal;font-weight:700;color:#fff}.tw-labels .legend em.sep{margin-left:6px}
.tw-labels .legend span{display:flex;align-items:center;gap:4px}.tw-labels .legend span[data-lamp]{cursor:pointer}.tw-labels .legend span[data-lamp]:hover{color:#fff}
.tw-labels .legend span.lg-racks{gap:10px}.tw-labels .legend i{width:9px;height:9px;border-radius:50%;flex:none}.tw-labels .legend b{font-weight:700;color:#fff;margin-left:2px}
@keyframes tw-hop{to{margin-top:-8px}}
/* what the machine room says under the pointer */
.tw-tip{position:absolute;z-index:3;pointer-events:none;background:rgba(28,34,51,.95);color:#fff;border-radius:8px;padding:6px 10px;font-size:12px;font-weight:600;line-height:1.5;white-space:pre;box-shadow:0 6px 16px rgba(20,30,60,.3);transform:scale(var(--ls,1));transform-origin:0 0}
.tw-tip[hidden]{display:none}
`;
