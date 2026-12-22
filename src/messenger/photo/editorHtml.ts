// The photo editor that opens before a photo is sent: crop, rotate, draw with a pen, undo. It runs in
// a WebView (already in the app, so it ships in a silent update) on an HTML canvas. The app
// posts {type:'load', src:<data URL>}; the page answers {type:'done', data:<JPEG data URL>,
// width, height}, {type:'cancel'} or {type:'error'}. Everything is kept in the photo's own
// pixels (crop rectangle, pen strokes), as turned so far, and drawn once at the end, at most 2048 px
// a side. Rotate turns the numbers and the drawing, never a second full-size canvas (iPhones refuse
// a canvas over about 16 million pixels, less than one photo of a new camera).
import {isRTL, t} from '../i18n';

export const MAX_SIDE = 2048; // the panel's PHOTO_MAX_SIDE: an edited photo is not resized again

// The page's words in the phone's language (Messenger's), as text and as script strings.
const say = (key: Parameters<typeof t>[0]) => t(key).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const js = (key: Parameters<typeof t>[0]) => JSON.stringify(t(key));

export const EDITOR_HTML = `<!doctype html>
<html dir="${isRTL() ? 'rtl' : 'ltr'}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<style>
html,body{margin:0;height:100%;background:#000;color:#fff;font:15px -apple-system,Roboto,"Segoe UI",sans-serif;overflow:hidden;touch-action:none;-webkit-user-select:none;user-select:none}
.bar{position:fixed;left:0;right:0;display:flex;align-items:center;gap:8px;padding:8px 12px;background:rgba(0,0,0,.6);z-index:3}
#top{top:0;padding-top:calc(8px + env(safe-area-inset-top));justify-content:space-between}
#bottom{bottom:0;padding-bottom:calc(10px + env(safe-area-inset-bottom));justify-content:center;flex-wrap:wrap}
button{min-height:44px;min-width:44px;border:0;border-radius:22px;background:rgba(255,255,255,.16);color:#fff;font:inherit;font-weight:600;padding:0 16px}
button.on{background:#fff;color:#000}
button.go{background:#25a36f}
button:disabled{opacity:.35}
.sw{min-width:32px;min-height:32px;width:32px;height:32px;padding:0;border:2px solid rgba(255,255,255,.8);border-radius:50%}
.sw.on{box-shadow:0 0 0 3px #000,0 0 0 5px #fff}
#stage{position:fixed;left:0;right:0;display:flex;align-items:center;justify-content:center}
canvas{display:block;touch-action:none}
#crop{position:absolute;border:2px solid #fff;box-shadow:0 0 0 9999px rgba(0,0,0,.55);display:none;touch-action:none}
.h{position:absolute;width:30px;height:30px;border-color:#fff;border-style:solid;border-width:0}
.tl{left:-4px;top:-4px;border-left-width:4px;border-top-width:4px}
.tr{right:-4px;top:-4px;border-right-width:4px;border-top-width:4px}
.bl{left:-4px;bottom:-4px;border-left-width:4px;border-bottom-width:4px}
.br{right:-4px;bottom:-4px;border-right-width:4px;border-bottom-width:4px}
.hidden{display:none!important}
#msg{position:fixed;inset:0;display:flex;align-items:center;justify-content:center;color:#ccc}
</style></head><body>
<div id="top" class="bar"><button id="cancel">${say('cancel')}</button><button id="done" class="go" disabled>${say('done')}</button></div>
<div id="stage"><canvas id="c"></canvas><div id="crop"><i class="h tl" data-h="tl"></i><i class="h tr" data-h="tr"></i><i class="h bl" data-h="bl"></i><i class="h br" data-h="br"></i></div></div>
<div id="msg">${say('editor.opening')}</div>
<div id="bottom" class="bar">
  <span id="tools"><button id="cropBtn">${say('editor.crop')}</button> <button id="turn">${say('editor.rotate')}</button> <button id="penBtn">${say('editor.pen')}</button> <button id="undo" disabled>${say('editor.undo')}</button></span>
  <span id="colors" class="hidden"></span>
  <span id="cropTools" class="hidden"><button id="cropTurn">${say('editor.rotate')}</button> <button id="cropReset">${say('editor.whole')}</button> <button id="cropApply" class="go">${say('editor.apply.crop')}</button></span>
</div>
<script>
(function(){
  var MAX=${MAX_SIDE}, COLORS=['#ff3b30','#ffcc00','#34c759','#0a84ff','#ffffff','#000000'];
  var c=document.getElementById('c'), g=c.getContext('2d'), stage=document.getElementById('stage');
  var cropEl=document.getElementById('crop'), img=null, crop=null, strokes=[], history=[];
  var mode='', color=COLORS[0], scale=1, box={x:0,y:0,w:0,h:0}, drawing=null, drag=null, rect=null;
  var turns=0; // quarter turns clockwise, 0 to 3
  function post(m){ if(window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
  function $(id){ return document.getElementById(id); }
  function show(id,on){ $(id).classList.toggle('hidden',!on); }
  function penWidth(){ return Math.max(4, Math.round(Math.max(crop.w,crop.h)/160)); }
  // The whole photo, as turned.
  function full(){ var w=img.naturalWidth, h=img.naturalHeight; return turns%2?{x:0,y:0,w:h,h:w}:{x:0,y:0,w:w,h:h}; }
  function turnRect(r,H){ return {x:H-r.y-r.h,y:r.x,w:r.h,h:r.w}; }
  // A quarter turn clockwise: the crop and the pen strokes turn with the photo.
  function quarter(){
    var H=full().h;
    crop=turnRect(crop,H);
    strokes.forEach(function(st){ st.points=st.points.map(function(p){ return [H-p[1],p[0]]; }); });
    turns=(turns+1)%4;
  }
  function rotate(){
    if(!img||drawing) return;
    var part=mode==='crop'&&rect?{x:rect.x/box.w,y:rect.y/box.h,w:rect.w/box.w,h:rect.h/box.h}:null;
    quarter(); history.push({kind:'turn'}); layout();
    if(part){ part=turnRect(part,1); rect={x:part.x*box.w,y:part.y*box.h,w:part.w*box.w,h:part.h*box.h}; place(); }
  }
  // Fit the current crop into the space between the bars.
  function layout(){
    if(!img) return;
    var top=$('top').offsetHeight, bottom=$('bottom').offsetHeight;
    var W=window.innerWidth, H=window.innerHeight-top-bottom-16;
    stage.style.top=(top+8)+'px'; stage.style.height=H+'px';
    scale=Math.min(W/crop.w, H/crop.h);
    var cw=Math.max(1,Math.round(crop.w*scale)), ch=Math.max(1,Math.round(crop.h*scale)), dpr=window.devicePixelRatio||1;
    c.style.width=cw+'px'; c.style.height=ch+'px'; c.width=Math.round(cw*dpr); c.height=Math.round(ch*dpr);
    var r=c.getBoundingClientRect(); box={x:r.left,y:r.top,w:cw,h:ch};
    draw();
  }
  function paint(ctx,s,ox,oy){
    var W=img.naturalWidth, H=img.naturalHeight;
    ctx.save(); ctx.scale(s,s); ctx.translate(-ox,-oy);
    if(turns===1) ctx.transform(0,1,-1,0,H,0);
    else if(turns===2) ctx.transform(-1,0,0,-1,W,H);
    else if(turns===3) ctx.transform(0,-1,1,0,0,W);
    ctx.drawImage(img,0,0); ctx.restore();
    ctx.lineCap='round'; ctx.lineJoin='round';
    strokes.forEach(function(st){
      ctx.strokeStyle=st.color; ctx.lineWidth=st.width*s; ctx.beginPath();
      st.points.forEach(function(p,i){ var x=(p[0]-ox)*s, y=(p[1]-oy)*s; if(i) ctx.lineTo(x,y); else ctx.moveTo(x,y); });
      if(st.points.length===1){ var p=st.points[0]; ctx.lineTo((p[0]-ox)*s+0.01,(p[1]-oy)*s); }
      ctx.stroke();
    });
  }
  function draw(){
    var dpr=c.width/box.w; g.setTransform(1,0,0,1,0,0); g.clearRect(0,0,c.width,c.height);
    g.setTransform(dpr,0,0,dpr,0,0); paint(g,scale,crop.x,crop.y);
    $('undo').disabled=!history.length;
  }
  function toImage(e){ return [crop.x+(e.clientX-box.x)/scale, crop.y+(e.clientY-box.y)/scale]; }
  function setMode(m){
    mode=m; $('penBtn').classList.toggle('on',m==='pen'); $('cropBtn').classList.toggle('on',m==='crop');
    show('colors',m==='pen'); show('cropTools',m==='crop'); show('tools',m!=='crop');
    cropEl.style.display=m==='crop'?'block':'none';
    layout(); // first: the bars may have changed height, and the photo's box with them
    if(m==='crop'){ rect={x:0,y:0,w:box.w,h:box.h}; place(); }
  }
  function place(){
    cropEl.style.left=(box.x-stage.getBoundingClientRect().left+rect.x)+'px'; cropEl.style.top=(box.y-stage.getBoundingClientRect().top+rect.y)+'px';
    cropEl.style.width=rect.w+'px'; cropEl.style.height=rect.h+'px';
  }
  COLORS.forEach(function(col){
    var b=document.createElement('button'); b.className='sw'+(col===color?' on':''); b.style.background=col; b.setAttribute('aria-label',${js('editor.pen.colour')});
    b.onclick=function(){ color=col; [].forEach.call($('colors').children,function(x){x.classList.remove('on');}); b.classList.add('on'); };
    $('colors').appendChild(b); $('colors').appendChild(document.createTextNode(' '));
  });
  // Pen: draw in the photo's own pixels.
  c.addEventListener('pointerdown',function(e){
    if(mode!=='pen') return; e.preventDefault(); c.setPointerCapture(e.pointerId);
    drawing={color:color,width:penWidth(),points:[toImage(e)]}; strokes.push(drawing); draw();
  });
  c.addEventListener('pointermove',function(e){ if(!drawing) return; e.preventDefault(); drawing.points.push(toImage(e)); draw(); });
  function endStroke(){ if(!drawing) return; history.push({kind:'stroke'}); drawing=null; draw(); }
  c.addEventListener('pointerup',endStroke); c.addEventListener('pointercancel',endStroke);
  // Crop: drag a corner, or the middle to move.
  cropEl.addEventListener('pointerdown',function(e){
    e.preventDefault(); cropEl.setPointerCapture(e.pointerId);
    drag={h:e.target.getAttribute('data-h')||'move',x:e.clientX,y:e.clientY,r:{x:rect.x,y:rect.y,w:rect.w,h:rect.h}};
  });
  cropEl.addEventListener('pointermove',function(e){
    if(!drag) return; e.preventDefault();
    var dx=e.clientX-drag.x, dy=e.clientY-drag.y, r=drag.r, n={x:r.x,y:r.y,w:r.w,h:r.h}, min=40;
    if(drag.h==='move'){ n.x=Math.min(Math.max(0,r.x+dx),box.w-r.w); n.y=Math.min(Math.max(0,r.y+dy),box.h-r.h); }
    else {
      if(drag.h.indexOf('l')>=0){ n.x=Math.min(Math.max(0,r.x+dx),r.x+r.w-min); n.w=r.x+r.w-n.x; }
      if(drag.h.indexOf('r')>=0){ n.w=Math.min(Math.max(min,r.w+dx),box.w-r.x); }
      if(drag.h.indexOf('t')>=0){ n.y=Math.min(Math.max(0,r.y+dy),r.y+r.h-min); n.h=r.y+r.h-n.y; }
      if(drag.h.indexOf('b')>=0){ n.h=Math.min(Math.max(min,r.h+dy),box.h-r.y); }
    }
    rect=n; place();
  });
  cropEl.addEventListener('pointerup',function(){ drag=null; });
  $('cropApply').onclick=function(){
    var next={x:crop.x+rect.x/scale,y:crop.y+rect.y/scale,w:rect.w/scale,h:rect.h/scale};
    if(next.w<8||next.h<8) return;
    history.push({kind:'crop',prev:crop}); crop=next; setMode('');
  };
  $('cropReset').onclick=function(){ rect={x:0,y:0,w:box.w,h:box.h}; var all=full(); if(crop.w!==all.w||crop.h!==all.h){ history.push({kind:'crop',prev:crop}); crop=all; } setMode(''); };
  $('turn').onclick=rotate; $('cropTurn').onclick=rotate;
  $('cropBtn').onclick=function(){ setMode(mode==='crop'?'':'crop'); };
  $('penBtn').onclick=function(){ setMode(mode==='pen'?'':'pen'); };
  $('undo').onclick=function(){
    var last=history.pop(); if(!last) return;
    if(last.kind==='stroke') strokes.pop(); else if(last.kind==='turn'){ quarter(); quarter(); quarter(); } else crop=last.prev;
    layout();
  };
  $('cancel').onclick=function(){ post({type:'cancel'}); };
  $('done').onclick=function(){
    $('done').disabled=true;
    setTimeout(function(){
      try{
        var s=Math.min(1,MAX/Math.max(crop.w,crop.h)), out=document.createElement('canvas');
        out.width=Math.max(1,Math.round(crop.w*s)); out.height=Math.max(1,Math.round(crop.h*s));
        var o=out.getContext('2d'); o.fillStyle='#fff'; o.fillRect(0,0,out.width,out.height); paint(o,s,crop.x,crop.y);
        post({type:'done',data:out.toDataURL('image/jpeg',0.88),width:out.width,height:out.height,edited:history.length>0});
      }catch(err){ post({type:'error',message:String(err&&err.message||err)}); $('done').disabled=false; }
    },30);
  };
  function load(src){
    var i=new Image();
    i.onload=function(){ img=i; turns=0; strokes=[]; history=[]; crop=full(); $('msg').classList.add('hidden'); $('done').disabled=false; setMode('pen'); };
    i.onerror=function(){ post({type:'error',message:${js('photo.cannot.edit')}}); };
    i.src=src;
  }
  function receive(e){ try{ var m=JSON.parse(e.data); if(m&&m.type==='load') load(m.src); }catch(_){} }
  window.addEventListener('message',receive); document.addEventListener('message',receive);
  window.addEventListener('resize',function(){ layout(); if(mode==='crop'){ rect={x:0,y:0,w:box.w,h:box.h}; place(); } });
  post({type:'ready'});
})();
</script></body></html>`;
