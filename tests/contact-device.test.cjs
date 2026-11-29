const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {configure,humanSend}=require('../modules/services/contactDevice');
test('registered ID survives restart and is only attached to sends for the paired VCP origin',t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'vcp-device-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    const id=configure(dir,'wss://dev.example/vcp');
    assert.match(id,/^[\w-]+$/);assert.equal(id,configure(dir,'https://dev.example'));
    assert.deepEqual(humanSend('user-1','https://dev.example/v1/chat/completions'),{kind:'human_send',deviceId:id,eventId:'user-1'});
    assert.ok(!humanSend('user-1','https://another.example/v1/chat/completions'));
    assert.ok(!humanSend(null,'https://dev.example'));
});
