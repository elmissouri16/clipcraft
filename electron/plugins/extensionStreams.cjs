const {serviceMethod,serviceValue,matchServiceContract}=require('../../shared/extensionServices.cjs');
const {abortError,checkAbort}=require('../system/cancel.cjs');
const {copyPayload}=require('./extensionData.cjs');
// Pull-based service streams keep at most one chunk in flight per consumer.
class ExtensionStreams {
 constructor(runtime){this.runtime=runtime;this.records=new Map();}
 live(job){return this.runtime.active.get(job.key)===job&&['running','activating'].includes(job.state);}
 async open(owner,input,operation,parentRequest,signal){
  if(!this.live(owner))throw Error('Stream consumer stopped');
  if(this.records.size>=64)throw Error('Too many open service streams');
  // The consumer knows the handle before the provider starts opening. It can
  // close the request even if it never receives an iterator.
  const id=input?.streamId;
  if(typeof id!=='string'||!/^[0-9a-f-]{36}$/.test(id)||this.records.has(id))throw Error('Invalid service stream ID');
  const controller=new AbortController(),record={id,owner,operation,controller,opening:true,busy:false};
  this.records.set(id,record);
  const streams=[...(this.runtime.requestStreams(owner,parentRequest,operation)||[]),record];
  try{
   const operationSignal=operation?this.runtime.operations.signal(operation):undefined;
   const requestSignal=AbortSignal.any([controller.signal,signal,operationSignal].filter(Boolean));
   checkAbort(requestSignal);
   if(!this.runtime.services.has(input.id))await this.runtime.activate('service:'+input.id,{operation,agentScope:this.runtime.executionScope(owner,parentRequest),streams,owner,parentRequest,signal:requestSignal});
   const service=this.runtime.services.get(input?.id);if(!service)throw Error('Service unavailable');
   if(this.records.get(id)!==record||!this.live(owner))throw Error('Stream consumer stopped');
   matchServiceContract(service.contract,input.contract);
   record.contract=serviceMethod(service.contract,input.method,service.contract?copyPayload(input.input,{label:'Service input'}).value:input.input,true);
   if(operation)this.runtime.operations.join(operation,service.job);
   record.provider=service.job;
   const result=await this.runtime.request(service.job,{type:'invoke',kind:'service-stream',streamId:id,name:service.local,method:input.method,input:input.input,...(operation?{operation}:{})},300000,owner,requestSignal,parentRequest,undefined,streams);
   if(result?.id!==id)throw Error('Service returned an invalid stream');
   if(this.records.get(id)!==record||!this.live(owner)||!this.live(service.job))throw Error('Service stream closed');
   if(requestSignal?.aborted||operationSignal?.aborted)throw Object.assign(Error('Service stream canceled'),{name:'AbortError'});
   record.opening=false;
   if(operationSignal){
    const abort=()=>this.close(owner,id).catch(()=>{});
    operationSignal.addEventListener('abort',abort,{once:true});
    record.cleanup=()=>operationSignal.removeEventListener('abort',abort);
   }
   return {id};
  }catch(error){
   this.abortDraft(record,error);
   await this.close(owner,id).catch(()=>{});
   throw error;
  }
 }
 record(owner,id){const record=this.records.get(id);if(!record||record.opening||record.owner!==owner||!this.live(owner)||!this.live(record.provider))throw Error('Service stream unavailable');if(record.operation)this.runtime.operations.authorize(owner,record.operation,'services.next');return record;}
 async next(owner,id,parentRequest,signal){
  const record=this.record(owner,id);if(record.busy)throw Error('Only one stream read may be pending');record.busy=true;
  try{
   const requestSignal=AbortSignal.any([record.controller.signal,signal].filter(Boolean));
   const streams=[...(this.runtime.requestStreams(owner,parentRequest,record.operation)||[]),record];
   const result=await this.runtime.request(record.provider,{type:'stream-next',name:id,...(record.operation?{operation:record.operation}:{})},300000,owner,requestSignal,parentRequest,undefined,streams);
   checkAbort(requestSignal);
   if(!result||typeof result.done!=='boolean')throw Error('Invalid stream result');
   if(result.done){this.records.delete(id);record.cleanup?.();}else if(record.contract)serviceValue(record.contract.output,result.value,'Service stream chunk');
   return result;
  }
  catch(error){this.abortDraft(record,error);await this.close(owner,id).catch(()=>{});throw error;}finally{record.busy=false;}
 }
 abortDraft(record,error){
  if(!record.wrote)return;
  const grant=this.runtime.operations?.grants.get(record.operation?.grant);
  if(grant)this.runtime.operations.abort(grant.op,error).catch(()=>{});
 }
 async close(owner,id,{cancel=false}={}){
  const record=this.records.get(id);if(!record||record.owner!==owner)return false;this.records.delete(id);record.cleanup?.();
  if(cancel)this.abortDraft(record,abortError());
  record.controller.abort();
  if(record.provider&&this.live(record.provider)){
   const closed=this.runtime.request(record.provider,{type:'stream-close',name:id},5000);
   if(cancel)closed.catch(()=>{});
   else try{await closed;}catch(error){this.abortDraft(record,error);throw error;}
  }
  return true;
 }
 async stopped(job){await Promise.allSettled([...this.records.values()].filter(r=>r.owner===job||r.provider===job).map(r=>this.close(r.owner,r.id)));}
}
module.exports={ExtensionStreams};
