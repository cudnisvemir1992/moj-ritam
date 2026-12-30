/* Dependency-free regressions against the actual inline application and service worker.
   The browser DOM/Storage/Cache APIs are simulated; all records are synthetic. */
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
const sw = fs.readFileSync(path.join(__dirname, '../service-worker.js'), 'utf8');
const KEY = 'tydenni_pohyb_v1';
const CACHE = 'moj-ritam-v4';
const day = (steps='', more={}) => ({steps, walkRescue:false, exerciseRescue:false,
  gym:false, exercises:{}, extras:[], ...more});
function week(days=[], plan=Array.from({length:7},()=>[])){
  return {plan, days:[...days,...Array.from({length:7-days.length},()=>day())]};
}
const seed = weeks => ({weeks,planVersion:2});
const plain = value => JSON.parse(JSON.stringify(value));

function appHarness(initial=seed({}), start=[2026,11,1]){
  let current = new Date(start[0],start[1]-1,start[2],12);
  class Clock extends Date {
    constructor(...args){ super(...(args.length ? args : [current.getTime()])); }
    static now(){ return current.getTime(); }
  }
  const alerts=[], downloads=[], entries=new Map([[KEY,JSON.stringify(initial)]]);
  const storage = {
    getItem: key => entries.get(key) ?? null,
    setItem: (key,value) => entries.set(key,String(value)),
    removeItem: key => entries.delete(key)
  };
  const createElement = tagName => {
    const elem = {
      tagName, value:'', textContent:'', innerHTML:'', children:[], listeners:{}, dataset:{},
      style:{setProperty(){}}, classList:{
        classes:new Set(), add(v){this.classes.add(v)}, remove(v){this.classes.delete(v)},
        contains(v){return this.classes.has(v)}, toggle(v,on){on?this.add(v):this.remove(v)}
      },
      addEventListener(name,fn){this.listeners[name]=fn},
      appendChild(child){this.children.push(child)},
      append(...children){this.children.push(...children)},
      replaceChildren(...children){this.children=children},
      setAttribute(){}, removeAttribute(){},
      querySelectorAll(){return []}, querySelector(){return null}
    };
    return elem;
  };
  const elements = new Map();
  const get = id => {
    if(!elements.has(id)) elements.set(id,createElement());
    return elements.get(id);
  };
  const input=createElement();
  const document={
    getElementById:get, createElement, documentElement:createElement(),
    querySelectorAll:()=>[], querySelector:()=>input, listeners:{}, visibilityState:'visible',
    addEventListener(name,fn){this.listeners[name]=fn}
  };
  get('statsView').classList.add('hidden');
  get('settingsView').classList.add('hidden');
  const window={
    listeners:{}, addEventListener(name,fn){this.listeners[name]=fn},
    scrollTo(){}, matchMedia:()=>({addEventListener(){}})
  };
  const context=vm.createContext({
    Date:Clock, Intl, document, window, navigator:{}, localStorage:storage,
    getComputedStyle:()=>({getPropertyValue:()=>''}), alert:s=>alerts.push(s),
    confirm:()=>true, setTimeout:fn=>fn(), captureDownload:(...args)=>downloads.push(args)
  });
  // Expose the real closure for tests without adding any production global or test hook.
  // Only rendering and Blob download are replaced by test doubles; statistics, navigation,
  // validation, import, export and event registrations run unchanged.
  const init='  load();\n  if(migratePlanV2(app)) save();\n  loadTheme();\n  renderWeek();';
  assert.ok(script.includes(init));
  vm.runInContext(script.replace(init, `
    renderWeek=()=>{ensureWeek(); syncVisibleSteps();};
    downloadBlob=(...args)=>captureDownload(...args);
    globalThis.api={
      get app(){return app}, get selected(){return dateKey(selectedDate())},
      get month(){return dateKey(statsMonthAnchor)}, get statsWeek(){return dateKey(statsWeekAnchor)},
      stepValue,acceptManualSteps,weekSimpleStats,monthSimpleStats,customSimpleStats,
      customStatsMissingDates,missingRitamCsvData,downloadCSV,exportJSON,importJSON,
      activePlanForDay,plannedCountForWeek,completedCountForWeek,ensureWeek,save,renderExtras,
      selectDate,showStats,showMain,updateSummary,updateDayStatus,resumeDay,
      dailyGoalForDate,weekGoalForMonday,dateKey,parseDateKey
    };
    load();
    if(migratePlanV2(app)) save();
    renderWeek();
  `), context);
  return {api:context.api,storage,entries,alerts,downloads,input,get,document,window,
    clock:(y,m,d)=>{current=new Date(y,m-1,d,12)},
    click:id=>get(id).listeners.click(),
    csv:(from,to)=>{context.api.downloadCSV(from,to);return downloads.at(-1)[1].replace(/^\ufeff/,'').split('\n').map(line=>line.split(';'))},
    json:()=>{context.api.exportJSON();return JSON.parse(downloads.at(-1)[1]).data},
    import: payload=>context.api.importJSON({text:async()=>JSON.stringify(payload)})
  };
}

test('month statistics follow selected day, including a week spanning two months and reopening',()=>{
  const h=appHarness(seed({'2026-10-26':week([day('2000'),day(),day(),day(),day(),day(),day('1000')])}));
  h.click('statsBtn'); h.click('statsMonthBtn');
  assert.equal(h.api.month,'2026-11-01');
  assert.equal(h.api.monthSimpleStats().avgSteps,1000);
  h.click('backStats');h.api.selectDate(h.api.parseDateKey('2026-10-26'));h.click('statsBtn');
  assert.equal(h.api.month,'2026-10-01');
  assert.equal(h.api.monthSimpleStats().avgSteps,2000);
  h.click('nextStatsMonth');
  assert.equal(h.api.month,'2026-11-01');
});

test('today missing is not warned, past missing is warned, zero and today steps survive CSV',()=>{
  const h=appHarness(seed({'2026-10-26':week([day(100),day(),day(0),day('-1')])}));
  const parse=h.api.parseDateKey;
  const missed=h.api.missingRitamCsvData(parse('2026-10-26'),parse('2026-11-03')).map(h.api.dateKey);
  assert.deepEqual(plain(missed),['2026-10-27','2026-10-29','2026-10-30','2026-10-31']);
  assert.equal(h.csv('2026-11-01','2026-11-01')[1][3],'');
  h.api.ensureWeek().days[6].steps=0;
  assert.equal(h.csv('2026-11-01','2026-11-01')[1][3],'0');
  h.api.ensureWeek().days[6].steps='321';
  assert.equal(h.csv('2026-11-01','2026-11-01')[1][3],'321');
});

test('CSV preserves original column order and exports both new exercise flags and archived scap accurately',()=>{
  const h=appHarness(seed({'2026-10-26':week([day(0,{
    exercises:{kickback:true,glute:false,scap:true},extras:['scap','glute','scap']}),
    day('123',{exercises:{glute:true,scap:false}})])}));
  const [header,one,two,three]=h.csv('2026-10-26','2026-10-28');
  assert.deepEqual(header,[
    'Týden od','Datum','Den','Kroky','Záchranný den – chůze','Záchranný den – cviky',
    'Posilovna – silový trénink','Kliky o stůl','Výpony na špičky','Jemný břišní zip',
    'Zvedání kolene','Zakopávání ve stoje','Unožování ve stoje','Zanožování ve stoje',
    'Stažení hýždí','Cviky navíc','Stažení lopatek (historie)']);
  assert.deepEqual(one.slice(13),['ANO','NE','Stažení lopatek | Stažení hýždí | Stažení lopatek','ANO']);
  assert.deepEqual(two.slice(13),['NE','ANO','','NE']);
  assert.equal(three[16],'');
});

test('midnight follows today within and across weeks, restores saved steps and preserves a manual date',()=>{
  const h=appHarness(seed({'2026-10-26':week([day(),day(),day(),day(),day(),day('11'),day('22')]),
    '2026-11-02':week([day('33'),day('44')])}),[2026,10,31]);
  const original=h.storage.getItem(KEY);
  assert.equal(h.input.value,'11');
  h.clock(2026,11,1);
  h.document.listeners.visibilitychange();
  assert.equal(h.api.selected,'2026-11-01'); assert.equal(h.input.value,'22');
  h.clock(2026,11,2);h.window.listeners.pageshow();
  assert.equal(h.api.selected,'2026-11-02'); assert.equal(h.input.value,'33');
  h.click('prevWeek');assert.equal(h.api.selected,'2026-10-26');
  h.clock(2026,11,3);h.window.listeners.focus();
  assert.equal(h.api.selected,'2026-10-26');
  h.click('todayBtn');assert.equal(h.api.selected,'2026-11-03');assert.equal(h.input.value,'44');
  h.api.selectDate(h.api.parseDateKey('2026-11-04')); // Manual future selection.
  h.clock(2026,11,4);h.window.listeners.focus();
  h.clock(2026,11,5);h.window.listeners.focus();
  assert.equal(h.api.selected,'2026-11-04');
  assert.equal(h.storage.getItem(KEY),original);
});

test('manual steps reject invalid entries without mutating a record, allow actual zero and intentional clearing',()=>{
  const h=appHarness();
  const d=day('123');
  for(const value of ['-1','1.5','1e3','NaN','9007199254740992','  ','1 2']){
    const input={value,validity:{badInput:false}};
    assert.equal(h.api.acceptManualSteps(input,d),false,value);
    assert.equal(d.steps,'123');assert.equal(input.value,'123');
  }
  assert.equal(h.api.acceptManualSteps({value:'',validity:{badInput:true}},d),false);
  assert.equal(d.steps,'123');
  assert.equal(h.api.acceptManualSteps({value:'0',validity:{badInput:false}},d),true);
  assert.equal(d.steps,'0');
  assert.equal(h.api.acceptManualSteps({value:'',validity:{badInput:false}},d),true);
  assert.equal(d.steps,'');
});

test('weekly, monthly, custom, progress and completeness use identical step validation; raw data is preserved',()=>{
  const values=['','  ',-5,'invalid',null,0,'1 200'];
  const h=appHarness(seed({'2026-11-02':week(values.map(v=>day(v)))}),[2026,11,8]);
  const parse=h.api.parseDateKey;
  for(const raw of [undefined,null,false,[],{},-1,NaN,Infinity,'1e3','+1','0.5',' ','0x10','9007199254740992']){
    assert.equal(h.api.stepValue(raw),null,String(raw));
  }
  for(const [raw,n] of [[0,0],['0',0],['123',123],['1 200',1200],['1\u00a0200',1200]]){
    assert.equal(h.api.stepValue(raw),n,String(raw));
  }
  assert.equal(h.api.weekSimpleStats().avgSteps,600);
  assert.equal(h.api.weekSimpleStats().totalSteps,1200);
  assert.equal(h.api.monthSimpleStats().avgSteps,600);
  assert.deepEqual(plain(h.api.customSimpleStats(parse('2026-11-02'),parse('2026-11-08'))),
    {totalSteps:1200,avgSteps:600,days:2,totalDays:7});
  h.api.updateSummary();
  assert.match(h.get('progressNumbers').textContent,/^1\s200/);
  assert.match(h.get('status-5').textContent,/Kroky zapsány/);
  assert.deepEqual(plain(h.api.customStatsMissingDates(parse('2026-11-02'),parse('2026-11-08')).map(h.api.dateKey)),
    ['2026-11-04','2026-11-05','2026-11-06']); // first recorded data is November 4, invalid values still warn.
  h.api.save();
  assert.deepEqual(JSON.parse(h.storage.getItem(KEY)).weeks['2026-11-02'].days.map(d=>d.steps),values);
  assert.equal(h.input.value,'1200');
});

test('scap survives a legacy import, migration, storage and JSON export but cannot be selected or planned actively',async()=>{
  const h=appHarness(seed({}),[2026,9,14]);
  const old=week([day(0,{exercises:{scap:true,glute:true,kickback:false},extras:['scap','glute','scap']})],
    [['scap','push'],['scap'],[],[],[],[],[]]);
  await h.import({data:{weeks:{'2026-09-14':old}},theme:'sea'});
  assert.equal(h.alerts.at(-1),'Záloha byla načtena.');
  const saved=h.json().weeks['2026-09-14'];
  assert.deepEqual(saved.days,old.days);
  assert.ok(saved.plan[0].includes('scap'));
  for(let i=0;i<7;i++) assert.ok(!h.api.activePlanForDay(saved.plan,i).includes('scap'));
  assert.ok(!html.includes('<option value="scap">'));
  assert.ok(!html.includes('<strong>Stažení lopatek ·'));
  assert.match(html,/Historický záznam/);
  assert.ok(!script.match(/const EXERCISES = \{[\s\S]*?\n  \};/)[0].includes('scap'));
  const actual=h.api.ensureWeek();
  assert.equal(h.api.plannedCountForWeek(actual),actual.plan.flat().filter(x=>x!=='scap').length);
  assert.equal(h.api.completedCountForWeek(actual),0);
  h.api.selectDate(h.api.parseDateKey('2026-09-21'));
  const fresh=h.api.ensureWeek();
  assert.ok(!JSON.stringify(fresh).includes('scap'));
  h.api.save();
  assert.deepEqual(JSON.parse(h.storage.getItem(KEY)).weeks['2026-09-14'].days,old.days);
});

test('extras render only literal text, preserve historical and unknown IDs, and do not write storage',()=>{
  const marker='<b data-synthetic-marker>Ukázka & text</b>';
  const extras=['scap','glute',marker,'constructor','scap','legacy-custom'];
  const h=appHarness(seed({'2031-02-03':week([day('42',{extras})])}),[2031,2,3]);
  const original=h.storage.getItem(KEY);
  const box=h.get('extra-list-0');
  Object.defineProperty(box,'innerHTML',{set(){assert.fail('Imported extras must never use innerHTML')}});
  h.api.renderExtras(0);
  assert.equal(box.children.length,extras.length);
  const strong=i=>box.children[i].children[0].children[0];
  const small=i=>box.children[i].children[0].children[1];
  assert.equal(strong(0).textContent,'Stažení lopatek');
  assert.equal(small(0).textContent,'Historický záznam');
  assert.equal(box.children[0].children.length,1);
  assert.equal(strong(1).textContent,'Stažení hýždí ');
  assert.equal(small(1).textContent,'5× po 5 s');
  assert.equal(strong(2).textContent,marker+' ');
  assert.deepEqual(strong(2).children.map(el=>el.tagName),['span']);
  assert.equal(strong(3).textContent,'constructor ');
  assert.equal(strong(4).textContent,'Stažení lopatek');
  assert.equal(strong(5).textContent,'legacy-custom ');
  assert.equal(h.storage.getItem(KEY),original);
  assert.deepEqual(plain(h.api.ensureWeek().days[0].extras),extras);
  // Delete only the selected removable record; duplicates and retired IDs survive.
  box.children[2].children[1].listeners.click();
  assert.deepEqual(JSON.parse(h.storage.getItem(KEY)).weeks['2031-02-03'].days[0].extras,
    ['scap','glute','constructor','scap','legacy-custom']);
});

test('JSON import rejects malformed extra lists without changing saved or in-memory data',async()=>{
  const h=appHarness(seed({'2031-02-03':week([day('42',{extras:['scap','legacy-custom']})])}),[2031,2,3]);
  const original=h.storage.getItem(KEY), memory=h.json();
  for(const extras of ['legacy-custom',null,['glute',42],['scap',{label:'synthetic'}]]){
    await h.import(seed({'2031-02-03':week([day('99',{extras})])}));
    assert.match(h.alerts.at(-1),/Neplatný seznam cviků navíc/);
    assert.equal(h.storage.getItem(KEY),original);
    assert.deepEqual(h.json(),memory);
  }
  const unknown='<b>syntetický historický údaj</b>';
  const valid=week([day('123',{extras:['scap',unknown,'glute','scap']})]);
  delete valid.days[1].extras; // Older backups may omit this field.
  await h.import(seed({'2031-02-03':valid}));
  assert.equal(h.alerts.at(-1),'Záloha byla načtena.');
  assert.deepEqual(h.json().weeks['2031-02-03'].days[0].extras,['scap',unknown,'glute','scap']);
  assert.deepEqual(h.json().weeks['2031-02-03'].days[1].extras,[]);
  assert.equal(h.csv('2031-02-03','2031-02-03')[1][15],
    'Stažení lopatek | '+unknown+' | Stažení hýždí | Stažení lopatek');
});

test('already stored malformed extra values are rendered safely without rewriting them',()=>{
  const extras=[{label:'<b>syntetický</b>',toString:'not a function'},42,null];
  const h=appHarness(seed({'2031-02-03':week([day('42',{extras})])}),[2031,2,3]);
  const original=h.storage.getItem(KEY),box=h.get('extra-list-0');
  Object.defineProperty(box,'innerHTML',{set(){assert.fail('Imported extras must never use innerHTML')}});
  h.api.renderExtras(0);
  assert.deepEqual(box.children.map(row=>row.children[0].children[0].textContent),
    extras.map(ex=>JSON.stringify(ex)+' '));
  assert.equal(h.storage.getItem(KEY),original);
  assert.deepEqual(plain(h.api.ensureWeek().days[0].extras),extras);
});

test('JSON import quota failure leaves previous storage and app unchanged, even when migration is needed',async()=>{
  const h=appHarness(seed({'2026-10-26':week([day('123')])}));
  const before=h.storage.getItem(KEY), memory=h.json();
  const set=h.storage.setItem;
  h.storage.setItem=(key,value)=>{if(key===KEY) throw Error('QuotaExceededError');set(key,value)};
  await h.import({weeks:{'2026-09-14':week([day('999')])}});
  assert.match(h.alerts.at(-1),/nepodařilo/);
  assert.equal(h.storage.getItem(KEY),before);
  assert.deepEqual(h.json(),memory);
  h.storage.setItem=set;
  h.api.save();
  assert.equal(h.storage.getItem(KEY),before);
});

test('JSON import verifies readback and rolls back a failed verification; successful migration persists once',async()=>{
  const h=appHarness(seed({'2026-10-26':week([day('123')])}));
  const before=h.storage.getItem(KEY), memory=h.json();
  const set=h.storage.setItem,get=h.storage.getItem;
  let bad=false,writes=0;
  h.storage.setItem=(key,value)=>{set(key,value);if(key===KEY){writes++;if(value.includes('999'))bad=true}};
  h.storage.getItem=key=>{if(key===KEY && bad){bad=false;return 'unverified'}return get(key)};
  const candidate={weeks:{'2026-09-14':week([day('999')])}};
  await h.import(candidate);
  assert.match(h.alerts.at(-1),/nepodařilo/);
  assert.equal(h.storage.getItem(KEY),before);
  assert.deepEqual(h.json(),memory);
  h.storage.setItem=(k,v)=>{set(k,v);if(k===KEY)writes++};h.storage.getItem=get;writes=0;
  await h.import(candidate);
  assert.equal(h.alerts.at(-1),'Záloha byla načtena.');
  assert.equal(writes,1);
  const newData=JSON.parse(h.storage.getItem(KEY));
  assert.equal(newData.weeks['2026-09-14'].days[0].steps,'999');
  assert.equal(newData.planVersion,2);
  assert.equal(newData.weeks['2026-09-14'].plan[0].join(','),'push,calf,knee');
});

test('malformed JSON week fails before storage or in-memory state changes',async()=>{
  const h=appHarness(seed({'2026-10-26':week([day('123')])}));
  const before=h.storage.getItem(KEY), memory=h.json();
  await h.import({weeks:{'2026-11-02':null}});
  assert.match(h.alerts.at(-1),/nepodařilo/);
  assert.equal(h.storage.getItem(KEY),before);assert.deepEqual(h.json(),memory);
});

test('dated step goal and storage key remain unchanged',()=>{
  const h=appHarness();
  const parse=h.api.parseDateKey;
  assert.equal(h.api.dailyGoalForDate(parse('2026-10-18')),6600);
  assert.equal(h.api.dailyGoalForDate(parse('2026-10-19')),7000);
  assert.equal(h.api.weekGoalForMonday(parse('2026-10-12')),46200);
  assert.equal(h.api.weekGoalForMonday(parse('2026-10-19')),49000);
  h.api.save();assert.ok(h.entries.has(KEY));
});

function workerHarness(){
  const handlers={}, stored=new Map([['./index.html',new Response('GOOD APP')]]);
  const cache={
    put:async(key,response)=>stored.set(typeof key==='string'?key:key.url,response),
    addAll:async()=>{}
  };
  const cacheNames=new Set(['moj-ritam-v2','moj-ritam-v3',CACHE,'unrelated-cache']);
  let networkResponse=new Response('new app'),offline=false;
  vm.runInNewContext(sw,{
    self:{addEventListener:(n,fn)=>handlers[n]=fn,skipWaiting(){},clients:{claim(){}}},
    caches:{open:async name=>{assert.equal(name,CACHE);return cache},
      keys:async()=>Array.from(cacheNames),delete:async k=>cacheNames.delete(k),
      match:async k=>stored.get(typeof k==='string'?k:k.url)},
    fetch:async()=>{if(offline)throw Error('offline');return networkResponse.clone()}
  });
  return {stored,cacheNames,setResponse:r=>{networkResponse=r},offline:()=>{offline=true},
    async request(url,mode){
      let result;const pending=[];
      handlers.fetch({request:{url,mode,method:'GET'},respondWith:p=>{result=p},waitUntil:p=>pending.push(p)});
      const response=await result;await Promise.all(pending);return response;
    },
    async activate(){let promise;handlers.activate({waitUntil:p=>{promise=p}});await promise}
  };
}

test('service worker skips 404/500 navigation responses and keeps previously cached good app for offline',async()=>{
  const h=workerHarness();
  for(const status of [404,500]){
    h.setResponse(new Response('ERROR',{status}));
    assert.equal((await h.request('/missing','navigate')).status,status);
    assert.equal(await h.stored.get('./index.html').clone().text(),'GOOD APP');
  }
  h.setResponse(new Response('UPDATED APP'));
  assert.equal((await h.request('/index.html','navigate')).status,200);
  assert.equal(await h.stored.get('./index.html').clone().text(),'UPDATED APP');
  h.offline();
  assert.equal(await (await h.request('/index.html','navigate')).text(),'UPDATED APP');
});

test('service worker caches only successful asset responses and removes only outdated app cache versions',async()=>{
  const h=workerHarness();
  h.setResponse(new Response('error',{status:404}));
  assert.equal((await h.request('/missing.css','cors')).status,404);
  assert.equal(h.stored.has('/missing.css'),false);
  h.setResponse(new Response('valid'));
  assert.equal((await h.request('/valid.css','cors')).status,200);
  assert.equal(await h.stored.get('/valid.css').text(),'valid');
  await h.activate();
  assert.deepEqual([...h.cacheNames],[CACHE,'unrelated-cache']);
});
