// The page that stamps a customer visit photo, in a hidden WebView (as the photo editor in
// src/messenger/photo/editorHtml.ts does: a canvas is the one way to draw on a picture here
// without a new native module, so it ships as a silent update).
// The app posts {type:'stamp', photo, tiles, lines, heading}; the page answers
// {type:'done', data:<JPEG data URL>} or {type:'error', message}.
// Tiles come as data URLs fetched by the app, so the canvas is never "tainted" by another site.
export const STAMP_MAX_SIDE = 1920;

export const STAMP_HTML = `<!DOCTYPE html>
<html><head><meta name="viewport" content="width=device-width,initial-scale=1">
<style>html,body{margin:0;background:#000}</style></head>
<body><canvas id="c"></canvas>
<script>
(function(){
  var MAX=${STAMP_MAX_SIDE}, TILE=256;
  function post(m){ if(window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m)); }
  function load(src){ return new Promise(function(ok,no){ var i=new Image(); i.onload=function(){ok(i)}; i.onerror=function(){no(new Error('image'))}; i.src=src; }); }
  function wrap(g,text,width){
    var words=String(text).split(' '), out=[], line='';
    for(var i=0;i<words.length;i++){
      var next=line?line+' '+words[i]:words[i];
      if(line && g.measureText(next).width>width){ out.push(line); line=words[i]; } else line=next;
    }
    if(line) out.push(line);
    return out;
  }
  async function stamp(m){
    var img=await load(m.photo);
    var k=Math.min(1, MAX/Math.max(img.width,img.height));
    var W=Math.round(img.width*k), H=Math.round(img.height*k);
    var c=document.getElementById('c'); c.width=W; c.height=H;
    var g=c.getContext('2d');
    g.drawImage(img,0,0,W,H);
    var S=Math.min(W,H), pad=Math.round(S*0.025);

    // The map, top left, faded.
    var box=Math.round(S*0.40);
    if(m.tiles && m.tiles.length){
      var s=box/TILE;
      g.save();
      g.beginPath(); g.rect(pad,pad,box,box); g.clip();
      g.globalAlpha=0.45;
      g.fillStyle='#e8e8e8'; g.fillRect(pad,pad,box,box);
      for(var i=0;i<m.tiles.length;i++){
        try{ var t=m.tiles[i]; var ti=await load(t.src); g.drawImage(ti,pad+t.left*s,pad+t.top*s,TILE*s,TILE*s); }catch(e){}
      }
      g.globalAlpha=1;
      var cx=pad+box/2, cy=pad+box/2, r=Math.max(5,Math.round(box*0.045));
      g.fillStyle='rgba(66,133,244,0.25)'; g.beginPath(); g.arc(cx,cy,r*2.4,0,7); g.fill();
      g.fillStyle='#fff'; g.beginPath(); g.arc(cx,cy,r+2,0,7); g.fill();
      g.fillStyle='#4285f4'; g.beginPath(); g.arc(cx,cy,r,0,7); g.fill();
      var fs0=Math.max(9,Math.round(box*0.055));
      g.font=fs0+'px sans-serif'; g.fillStyle='rgba(0,0,0,0.7)'; g.textAlign='left'; g.textBaseline='bottom';
      g.fillText('\\u00a9 OpenStreetMap',pad+4,pad+box-3);
      g.restore();
    }

    // The lines, top right, white with a shadow.
    var fs=Math.max(14,Math.round(S*0.038));
    g.save();
    g.font='600 '+fs+'px sans-serif'; g.textAlign='right'; g.textBaseline='top';
    g.fillStyle='#fff'; g.shadowColor='rgba(0,0,0,0.85)'; g.shadowBlur=Math.round(fs*0.35); g.shadowOffsetX=1; g.shadowOffsetY=1;
    // Beside the map the lines are narrower; below it they have the whole width.
    var step=Math.round(fs*1.22), y=pad;
    function widthAt(y){ return y+step>pad+box ? W-pad*2 : W-box-pad*3; }
    (m.lines||[]).forEach(function(line){
      wrap(g,line,widthAt(y)).slice(0,3).forEach(function(part){ g.fillText(part,W-pad,y); y+=step; });
    });
    g.restore();

    // The compass, bottom left: the dial turns so its N points north.
    var R=Math.round(S*0.11), ox=pad+R, oy=H-pad-R;
    var rot=(typeof m.heading==='number' && m.heading>=0) ? -m.heading*Math.PI/180 : 0;
    g.save();
    g.translate(ox,oy);
    g.fillStyle='rgba(0,0,0,0.35)'; g.beginPath(); g.arc(0,0,R,0,7); g.fill();
    g.strokeStyle='rgba(255,255,255,0.85)'; g.lineWidth=Math.max(2,R*0.05); g.beginPath(); g.arc(0,0,R*0.92,0,7); g.stroke();
    g.rotate(rot);
    g.fillStyle='#fff'; g.font='700 '+Math.round(R*0.26)+'px sans-serif'; g.textAlign='center'; g.textBaseline='middle';
    [['N',0],['E',90],['S',180],['W',270]].forEach(function(p){
      var a=p[1]*Math.PI/180; g.save(); g.translate(Math.sin(a)*R*0.68,-Math.cos(a)*R*0.68); g.rotate(a); g.fillText(p[0],0,0); g.restore();
    });
    g.fillStyle='#29b6f6'; g.beginPath(); g.moveTo(0,-R*0.5); g.lineTo(R*0.12,0); g.lineTo(-R*0.12,0); g.closePath(); g.fill();
    g.fillStyle='rgba(255,255,255,0.8)'; g.beginPath(); g.moveTo(0,R*0.5); g.lineTo(R*0.12,0); g.lineTo(-R*0.12,0); g.closePath(); g.fill();
    g.restore();

    post({type:'done', data:c.toDataURL('image/jpeg',0.85), width:W, height:H});
  }
  function onMessage(e){
    var m; try{ m=JSON.parse(e.data); }catch(x){ return; }
    if(m && m.type==='stamp') stamp(m).catch(function(err){ post({type:'error', message:String(err && err.message || err)}); });
  }
  window.addEventListener('message',onMessage);
  document.addEventListener('message',onMessage);
  post({type:'ready'});
})();
</script></body></html>`;
