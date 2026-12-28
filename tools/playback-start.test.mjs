import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';
const main=readFileSync(new URL('../src/main.js',import.meta.url),'utf8');
function section(start,end){const a=main.indexOf(start),b=main.indexOf(end,a);assert.ok(a>=0&&b>a);return main.slice(a,b);}
const resolver=section('const pendingStreams = new Map();','function warmStream(track) {');
const failure=section('function advanceFailedTrack(token) {','const pendingStreams = new Map();');
const prewarm=section('function warmNextNativeMp3() {','function preloadNext() {');
const track={title:'Song',author:'Artist',duration:180,stream_url:'sc_api:fixture',source:'soundcloud'};
function make({invoke,alternativeStream=()=>Promise.resolve(''),S={token:1,queue:[],track,manualSelection:true},policy=()=>true,...extra}={}){
 const ctx={URL,DOMException,setTimeout,clearTimeout,Date,JSON,console,invoke:invoke||(()=>Promise.resolve('https://fixture/audio')),alternativeStream,S,routeVersion:1,failedStreams:new Set(),pausedByUser:false,navigator:{connection:{}},RecommendationPolicy:{allowedAudio:policy},...extra};
 const api=runInNewContext(resolver+'\n'+failure+'\n'+prewarm+'\n({prepareStream,prepareStrictStream,resolveForPlayback,manualResolveKey,cachedResolved,rememberResolved,advanceFailedTrack,warmNextNativeMp3,takeWarmMp3})',ctx);
 return {api,ctx};
}
test('imported rows skip metadata duplicates and unknown lengths before reusing a recording',()=>{
 const row={...track,source:'vk',stream_url:''};
 const S={search:[row,{...track,duration:0,stream_url:'wrong'},track],wave:[],daily:[]};
 const {ctx}=make({S,keyOf:t=>t.author+'|'+t.title,playableVersion:t=>t.stream_url?t:null});
 assert.equal(runInNewContext('playbackVersion(S.search[0])',ctx).stream_url,track.stream_url);
});
test('completed warm resolution is reused only for exact identity and duration',async()=>{
 const calls=[];const {api}=make({invoke:(n,args)=>{calls.push(args);return Promise.resolve('https://fixture/'+calls.length)}});
 assert.equal(await api.prepareStream(track),'https://fixture/1');
 assert.equal(await api.prepareStream({...track}),'https://fixture/1');
 assert.equal(calls.length,1);assert.equal(calls[0].expectedArtist,'Artist');assert.equal(calls[0].expectedTitle,'Song');
 assert.equal(await api.prepareStream({...track,duration:190}),'https://fixture/2');
 assert.equal(await api.prepareStream({...track,title:'Song Remix'}),'https://fixture/3');
});
test('offline route changes invalidate late resolution',async()=>{
 let finish;const {api,ctx}=make({invoke:()=>new Promise(resolve=>finish=resolve)});
 const pending=api.prepareStream(track);ctx.routeVersion++;
 finish('https://fixture/old');await assert.rejects(pending,{name:'AbortError'});
 assert.equal(api.cachedResolved(api.manualResolveKey(track)),'');
});
test('rejected primary waits for exact alternative, not a stale or empty result',async()=>{
 const calls=[];const {api}=make({invoke:()=>Promise.reject(Error('primary failed')),alternativeStream:(selected,excluded)=>{calls.push([selected.title,selected.author,excluded[0]]);return Promise.resolve('https://fixture/backup')}});
 assert.equal(await api.resolveForPlayback(track,1),'https://fixture/backup');assert.deepEqual(calls,[['Song','Artist','sc_api:fixture']]);
});
test('a stale selection never launches its delayed alternate',async()=>{
 let finish;let backups=0;const {api,ctx}=make({invoke:()=>new Promise((_,reject)=>finish=reject),alternativeStream:()=>{backups++;return Promise.resolve('https://fixture/backup')}});
 const pending=api.resolveForPlayback(track,1);ctx.S.token=2;finish(Error('stale'));await assert.rejects(pending);assert.equal(backups,0);
});
test('manual Audius warm flag only applies to canonical API; cache does not persist signed route',async()=>{
 const calls=[];const {api}=make({invoke:(n,args)=>{calls.push(args);return Promise.resolve('https://fixture/signed')}});
 const a={...track,stream_url:'https://api.audius.co/v1/tracks/abcd/stream?app_name=INTERPLAY',source:'audius'};
 await api.prepareStream(a,true);await api.prepareStream(a,true);assert.equal(calls.length,1);assert.equal(calls[0].warmAudius,true);
 await api.prepareStream({...a,stream_url:'https://example.com/v1/tracks/abcd/stream'},true);assert.equal(calls[1].warmAudius,undefined);
});
test('strict cached selection never bypasses policy or refresh',async()=>{
 let accepted=true;let calls=0;const {api}=make({policy:()=>accepted,invoke:name=>{assert.equal(name,'resolve_recommendation_audio');return Promise.resolve('https://fixture/'+ ++calls)}});
 const t={...track,recommendationPlayback:true};assert.equal(await api.prepareStrictStream(t),'https://fixture/1');assert.equal(await api.prepareStrictStream(t),'https://fixture/1');
 assert.equal(await api.prepareStrictStream(t,true),'https://fixture/2');assert.equal(await api.prepareStrictStream(t),'https://fixture/2');accepted=false;await assert.rejects(api.prepareStrictStream(t));
});
test('manual failed selection remains selected instead of skipping another track',()=>{
 const subs=[];let skipped=0;const {api,ctx}=make({setSub:s=>subs.push(s),playNext:()=>skipped++,S:{token:1,track,manualSelection:true}});
 api.advanceFailedTrack(1);assert.equal(ctx.S.track,track);assert.equal(skipped,0);assert.match(subs[0],/повторить/);
});
test('next MP3 prewarm is single, exact, bounded, and one-shot',async()=>{
 let calls=0;const next={...track,title:'Next',stream_url:'https://rus.hitmotop.com/get/music/test.mp3'};
 const {api}=make({S:{token:3,queue:[track,next],track,repeat:'off'},systemVolume:false,appHidden:false,eco:()=>false,musicOffline:()=>false,window:{studio:{cache:()=>24}},audio:{paused:false},audioIsPlaying:()=>true,nextIndex:()=>1,keyOf:t=>t.title,savedFiles:new Map(),publicAudioURL:()=>true,invoke:(n,args)=>{assert.equal(n,'player_mp3');assert.equal(args.url,next.stream_url);calls++;return Promise.resolve('test bytes')}});
 api.warmNextNativeMp3();api.warmNextNativeMp3();assert.equal(calls,1);assert.equal(api.takeWarmMp3('https://different'),null);assert.equal(await api.takeWarmMp3(next.stream_url),'test bytes');assert.equal(api.takeWarmMp3(next.stream_url),null);api.warmNextNativeMp3();assert.equal(calls,1);
});

const playUrlSource=section('async function playUrl(url) {','// Keep only known working replacements');
const mp3Url='https://rus.hitmotop.com/get/music/fixture.mp3';
function mobileMp3(isIOS,failDirect=false){
 const actions=[];let src='';const audio={paused:false,get src(){return src;},set src(v){src=v;actions.push(['src',v]);},play(){actions.push(['play',src]);return failDirect&&src===mp3Url?Promise.reject(Error('direct unavailable')):Promise.resolve();},pause(){actions.push(['pause']);},removeAttribute(){src='';actions.push(['remove']);},load(){actions.push(['load']);}};
 const ctx={isIOS,systemVolume:true,window:{hlsInstance:null},S:{token:1,streamAttempt:{}},audio,Blob,ArrayBuffer,Uint8Array,DOMException,setTimeout,clearTimeout,URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL:()=>{}},activeLocalBlob:null,pausedByUser:false,isCatalogMp3:()=>true,takeWarmMp3:()=>null,useNativeAudio(){},invoke:(name,args)=>{actions.push(['invoke',name,args.url]);return Promise.resolve(new Uint8Array([0xff,0xfb]));}};
 return {actions,play:runInNewContext(playUrlSource+'\nplayUrl',ctx)};
}
test('Android validated MP3 transfer starts before any browser play attempt',async()=>{
 const {actions,play}=mobileMp3(false);await play(mp3Url);
 assert.deepEqual(actions,[['invoke','player_mp3',mp3Url],['src','blob:fixture'],['play','blob:fixture']]);
});
test('iPhone retains progressive-first with validated native fallback on failure',async()=>{
 const direct=mobileMp3(true);await direct.play(mp3Url);assert.deepEqual(direct.actions,[['src',mp3Url],['play',mp3Url]]);
 const failed=mobileMp3(true,true);await failed.play(mp3Url);assert.deepEqual(failed.actions,[['src',mp3Url],['play',mp3Url],['pause'],['remove'],['load'],['invoke','player_mp3',mp3Url],['src','blob:fixture'],['play','blob:fixture']]);
});
test('manual Audius search warms only its current top track, not automatic results',()=>{
 const source=section('const warmSearch = debounce((seq,t)=>{','async function runSearch(raw, automatic = false) {');
 const a={title:'Top',stream_url:'https://api.audius.co/v1/tracks/a/stream?app_name=INTERPLAY'},b={title:'Second',stream_url:'https://api.audius.co/v1/tracks/b/stream?app_name=INTERPLAY'};
 const S={nav:'search',searchSeq:4,search:[a,b],manualSearch:false,track:null},calls=[],pendingStreams=new Map();
 const warm=runInNewContext(source+'\nwarmSearch',{S,pendingStreams,isAudiusRoute:u=>u.startsWith('https://api.audius.co/'),keyOf:t=>t.title,warmStream:t=>calls.push(t.title),debounce:fn=>fn});
 warm(4,a);assert.deepEqual(calls,[]);S.manualSearch=true;warm(4,b);warm(3,a);assert.deepEqual(calls,[]);warm(4,a);assert.deepEqual(calls,['Top']);pendingStreams.set(1,1);pendingStreams.set(2,2);warm(4,a);assert.deepEqual(calls,['Top']);
});
