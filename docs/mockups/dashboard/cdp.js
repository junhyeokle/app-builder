// minimal CDP driver: node cdp.js  (exports helper)
const {spawn}=require('child_process');const fs=require('fs');const os=require('os');const path=require('path');
const CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
async function launch(port){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdp-'));
  const p=spawn(CHROME,['--headless=new','--disable-gpu','--hide-scrollbars','--no-first-run','--allow-file-access-from-files','--remote-debugging-port='+port,'--user-data-dir='+dir,'about:blank'],{stdio:'ignore'});
  for(let i=0;i<50;i++){try{const r=await fetch(`http://127.0.0.1:${port}/json/version`);if(r.ok)break}catch(e){}await new Promise(r=>setTimeout(r,200))}
  const t=await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`,{method:'PUT'})).json();
  const ws=new WebSocket(t.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
  let id=0;const pend=new Map();const logs=[];
  ws.onmessage=m=>{const d=JSON.parse(m.data);if(d.id&&pend.has(d.id)){pend.get(d.id)(d);pend.delete(d.id)}else if(d.method==='Runtime.exceptionThrown')logs.push('EXC '+JSON.stringify(d.params.exceptionDetails.exception&&d.params.exceptionDetails.exception.description||d.params.exceptionDetails.text));else if(d.method==='Runtime.consoleAPICalled'&&['error','assert'].includes(d.params.type))logs.push('CONSOLE '+d.params.args.map(a=>a.value||a.description).join(' '))};
  const send=(method,params={})=>new Promise(r=>{const i=++id;pend.set(i,r);ws.send(JSON.stringify({id:i,method,params}))});
  await send('Runtime.enable');await send('Page.enable');
  return {send,logs,
    async goto(url,w,h){await send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:w<500?2:1,mobile:w<500});await send('Page.navigate',{url});await new Promise(r=>setTimeout(r,700))},
    async ev(expr){const r=await send('Runtime.evaluate',{expression:expr,awaitPromise:true,returnByValue:true});if(r.result&&r.result.exceptionDetails)return 'ERR '+JSON.stringify(r.result.exceptionDetails.exception&&r.result.exceptionDetails.exception.description);return r.result.result.value},
    async shot(file){const r=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(file,Buffer.from(r.result.data,'base64'))},
    close(){try{ws.close()}catch(e){}p.kill('SIGKILL');try{fs.rmSync(dir,{recursive:true,force:true})}catch(e){}}};
}
module.exports={launch};
