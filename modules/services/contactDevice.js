'use strict';
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
let identity,serverOrigin;
function origin(url){try{return new URL(String(url).replace(/^ws(s?):/,'http$1:')).origin;}catch{return undefined;}}
function configure(root,url){
    identity=undefined;serverOrigin=origin(url);
    if(!serverOrigin)return;
    const file=path.join(root,'contact-device-id');
    try{
        if(!fs.existsSync(file))fs.writeFileSync(file,randomUUID(),{flag:'wx',mode:0o600});
        const id=fs.readFileSync(file,'utf8').trim();
        if(/^[\w-]{1,160}$/.test(id))identity=id;
    }catch(e){console.warn('[ContactUser] device identity unavailable:',e.code);}
    return identity;
}
function humanSend(eventId,url){return identity && eventId && origin(url)===serverOrigin ? {kind:'human_send',deviceId:identity,eventId} : undefined;}
module.exports={configure,humanSend};
