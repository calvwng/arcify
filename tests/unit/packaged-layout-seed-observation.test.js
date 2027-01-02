import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {writeObservedSyntheticSeed,readSyntheticSeedObservation} from '../../scripts/packaged-layout-seed-observation.mjs';

const seed={version:3,revision:1,fingerprint:'seed-fingerprint',cohorts:[{id:'seed',signature:[{url:'http://127.0.0.1/private-synthetic'}]}]};
function setup(t,writeError=null){
 const prior=globalThis.chrome,priorReceipt=globalThis.__packagedSyntheticSeedReceipt;
 const calls=[],listeners=[];
 globalThis.chrome={storage:{local:{set:async value=>{calls.push(structuredClone(value));if(writeError)throw writeError;listeners[0]({spaceDurableTodayLayout:{oldValue:{version:3,revision:9,cohorts:[]},newValue:value.spaceDurableTodayLayout}},'local');}},
  onChanged:{addListener:fn=>listeners.push(fn)}}};
 t.after(()=>{globalThis.chrome=prior;if(priorReceipt===undefined)delete globalThis.__packagedSyntheticSeedReceipt;else globalThis.__packagedSyntheticSeedReceipt=priorReceipt;});
 return {calls,emit:(changes,area)=>listeners[0](changes,area)};
}
test('seed observer records exact single synthetic write and subsequent replacement without raw URLs',async t=>{
 const {calls,emit}=setup(t);await writeObservedSyntheticSeed({seed,historyId:'seed'});
 emit({spaceDurableTodayLayout:{oldValue:seed,newValue:{version:3,revision:10,fingerprint:'new',cohorts:[]}}},'local');
 emit({unrelated:{newValue:seed}},'local');emit({spaceDurableTodayLayout:{newValue:seed}},'sync');
 const r=readSyntheticSeedObservation();assert.deepEqual(calls,[{spaceDurableTodayLayout:seed}]);
 assert.equal(r.events.length,2);assert.equal(r.events[0].next.hasSeed,true);assert.equal(r.events[1].old.hasSeed,true);assert.equal(r.events[1].next.hasSeed,false);
 assert.equal(r.seed.fingerprint,'seed-fingerprint');assert.equal(r.events[1].next.revision,10);assert(r.writeReturnedAt>=r.startedAt);assert.equal(r.dropped,0);
 assert(!JSON.stringify(r).includes('http://'));r.events.length=0;assert.equal(readSyntheticSeedObservation().events.length,2);
});
test('observer is bounded and reports overflow instead of silently claiming complete coverage',async t=>{
 const {emit}=setup(t);await writeObservedSyntheticSeed({seed,historyId:'seed'});
 for(let i=0;i<40;i++)emit({spaceDurableTodayLayout:{newValue:seed}},'local');
 const r=readSyntheticSeedObservation();assert.equal(r.events.length,32);assert.equal(r.dropped,9);
});
test('failed seed write propagates original error with no retry',async t=>{
 const error=Error('synthetic storage failure');const {calls}=setup(t,error);
 await assert.rejects(writeObservedSyntheticSeed({seed,historyId:'seed'}),e=>e===error);
 assert.equal(calls.length,1);assert.equal(readSyntheticSeedObservation().writeReturnedAt,null);
});
test('fixture preserves original seed and history checks, original error, and Move ordering',async()=>{
 const source=await readFile(new URL('../../scripts/packaged-layout-exhaustion.mjs',import.meta.url),'utf8');
 const steps=['await control.evaluate(writeObservedSyntheticSeed,{seed,historyId})','await worker.close()',"'old synthetic worker exit'",'seeded=await observe()','assert(await readDurableLayout(seeded.ledger))',"assert(seededHistory,'Synthetic pending input was lost before Move')","assert.deepEqual({...seededHistory,overrides:[]},history,","receipt.seedFailure.observation=await control.evaluate(readSyntheticSeedObservation)","throw error;","receipt.seedObserved=seededHistory","await move(setup.ids,target.id)"];
 const sub=source.slice(source.indexOf('const seedBoundaries='),source.indexOf(' observed=await poll',source.indexOf('const seedBoundaries=')));
 let prev=-1;for(const step of steps){const index=sub.indexOf(step);assert(index>prev,step);prev=index;}
 assert.equal(sub.split('writeObservedSyntheticSeed').length,2);assert.equal(sub.split('seeded=await observe()').length,2);
});
