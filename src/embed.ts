// html 埋め込み（小さな動くページ）を、ネットワークなしの sandbox iframe で動かす。
// appifactEmbed の load/save/onLoad/read/onRead/change/show をこのアプリ内で再現する。

function parseState(state: unknown): unknown {
  if (typeof state !== "string" || !state) return null;
  try {
    return JSON.parse(state);
  } catch {
    return null;
  }
}

export function embedSrcdoc(html: string, state: unknown): string {
  const initial = JSON.stringify(parseState(state)).replace(/</g, "\\u003c");
  const csp = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";
  const shim = `<script>(function(){
var saved=${initial};var loadCbs=[],readCbs=[],board=null,pend={},seq=0;
function clone(v){return v==null?null:JSON.parse(JSON.stringify(v))}
addEventListener('message',function(e){var m=e.data;if(!m||m.__wb!==1)return;
 if(m.t==='state'){saved=m.state;loadCbs.forEach(function(f){try{f(clone(saved))}catch(x){console.error(x)}})}
 else if(m.t==='board'){board=m.board;readCbs.forEach(function(f){try{f(board)}catch(x){console.error(x)}})}
 else if(m.t==='changed'){var cb=pend[m.seq];delete pend[m.seq];if(cb)try{cb(!!m.ok)}catch(x){console.error(x)}}});
window.appifactEmbed={
 load:function(){return clone(saved)},
 save:function(o){saved=clone(o);parent.postMessage({__wb:1,t:'save',state:saved},'*')},
 onLoad:function(f){loadCbs.push(f)},
 read:function(){return board},
 onRead:function(f){readCbs.push(f);if(board)setTimeout(function(){f(board)},0)},
 change:function(edits,cb){if(!board||!board.canChange)return false;var s=++seq;pend[s]=cb;parent.postMessage({__wb:1,t:'change',seq:s,edits:edits},'*');return true},
 show:function(id){parent.postMessage({__wb:1,t:'show',id:id},'*')}
};
try{Object.defineProperty(window,'localStorage',{get:function(){throw new Error('localStorage is not available')}})}catch(e){}
window.alert=window.confirm=window.prompt=function(){};
addEventListener('keydown',function(e){if(e.key==='Escape')parent.postMessage({__wb:1,t:'escape'},'*')});
})()</script>`;
  const base = `<style>html,body{margin:0;height:100%;font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif;font-size:14px;color:#26251F;background:#fff}</style>`;
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}">${shim}${base}</head><body>${html}</body></html>`;
}
