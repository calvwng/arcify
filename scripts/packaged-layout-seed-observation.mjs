// Hosted synthetic fixture only. Keep a bounded passive record of seed storage
// changes; never alter the worker, retry the seed, or relax the precondition.
export async function writeObservedSyntheticSeed({seed,historyId}) {
 const key='spaceDurableTodayLayout',events=[],capacity=32;
 let dropped=0;
 const summarize=value=>({
  present:!!value,version:value?.version??null,revision:value?.revision??null,
  fingerprint:typeof value?.fingerprint==='string'?value.fingerprint:null,
  cohortCount:Array.isArray(value?.cohorts)?value.cohorts.length:null,
  hasSeed:Array.isArray(value?.cohorts)&&value.cohorts.some(c=>c?.id===historyId)
 });
 const listener=(changes,area)=>{
  if(area!=='local'||!Object.hasOwn(changes,key))return;
  if(events.length>=capacity){dropped++;return;}
  const change=changes[key];
  events.push({at:Date.now(),old:summarize(change.oldValue),next:summarize(change.newValue)});
 };
 chrome.storage.onChanged.addListener(listener);
 const startedAt=Date.now(),documentStart=performance.timeOrigin;
 let writeReturnedAt=null;
 globalThis.__packagedSyntheticSeedReceipt=()=>({startedAt,writeReturnedAt,documentStart,seed:summarize(seed),events:structuredClone(events),dropped});
 await chrome.storage.local.set({[key]:seed});
 writeReturnedAt=Date.now();
}

export function readSyntheticSeedObservation(){
 return globalThis.__packagedSyntheticSeedReceipt?.()??null;
}
