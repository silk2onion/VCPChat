'use strict';
const fs=require('fs/promises'),path=require('path');
module.exports=async function apply(host,a){
 const agent=await host.findAgent(a.maid);
 if(agent.id!==a.maid&&agent.name!==a.maid)throw Error('Agent 必须精确匹配');
 if(typeof a.topic_id!=='string'||!/^[\w-]{1,160}$/.test(a.topic_id))throw Error('无效话题 ID');
 const topicId=a.topic_id, scope={itemId:agent.id,itemType:'agent',topicId};
 const existing=agent.topics?.find(t=>t.id===topicId);
 if(a.command==='DescribeSharedTopic')return {topic_id:existing?.id,topic_name:existing?.name};
 if(a.command==='NotifySharedTopic'){
  if(!existing||!/^contact_[\w-]+$/.test(a.message_id))throw Error('提醒没有对应话题');
  const dir=path.join(host.appDataRoot,'shared-alert-receipts'),receipt=path.join(dir,a.message_id);
  const confirmed=async()=>{try{return JSON.parse(await fs.readFile(receipt,'utf8')).shown===true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
  if(a.receipt_only)return {delivery_id:a.delivery_id,notified:await confirmed()};
  if(typeof host.sharedUI!=='function')throw Error('聊天提醒窗口未就绪');
  await fs.mkdir(dir,{recursive:true});
  try{await fs.writeFile(receipt,JSON.stringify({topicId,delivery_id:a.delivery_id}),{flag:'wx',mode:0o600});}
  catch(e){if(e.code==='EEXIST')return {delivery_id:a.delivery_id,notified:await confirmed()};throw e;}
  host.sharedUI('alert',{scope,title:a.topic_name,body:a.message,id:a.message_id});
  await fs.writeFile(receipt,JSON.stringify({topicId,delivery_id:a.delivery_id,shown:true}),{mode:0o600});
  return {delivery_id:a.delivery_id,notified:true};
 }
 if(a.command!=='ApplySharedMessage'||typeof a.message_id!=='string'||!['user','assistant'].includes(a.role)||typeof a.message!=='string')throw Error('无效共享消息');
 await host.historyMutationQueue.run(scope,async()=>{const h=await host.historyMutationQueue.read(scope);
  const old=h.find(m=>m.id===a.message_id);
  if(old){
   if(!a.reconcile || old.role!=='assistant' || (old.content===a.message&&!old.isThinking&&old.finishReason==='completed'))return;
   Object.assign(old,{content:a.message,isThinking:false,finishReason:'completed',error:null});
  }else h.push({id:a.message_id,content:a.message,role:a.role,name:a.role==='user'?'用户':agent.name,agentId:agent.id,timestamp:a.created_at,isThinking:false,finishReason:'completed'});await host.historyMutationQueue.write(scope,h);});
 if(!existing)await host.updateAgent(agent.id,c=>{const topics=c.topics||[];return {config:topics.some(t=>t.id===topicId)?c:{...c,topics:[{id:topicId,name:a.topic_name,createdAt:a.created_at,unread:true,locked:true},...topics]}}});
 host.sharedUI?.('refresh',{scope,id:a.message_id});return {topic_id:topicId,message_id:a.message_id};
};
