import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import ToneMidi from '@tonejs/midi';
import { Chord, Note } from 'tonal';
import { audioDir, loadStoryAudioTimeline } from './story_audio_timeline.mjs';

const { Midi } = ToneMidi;
const seed = 20261128;
const ppq = 2400;
export const programs = {
  lead_strings: [40, 40, 41, 41],
  cello: [42, 42],
  ensemble: [49, 48, 49],
  harp_piano: [46, 0],
  pizz_pulse: [45, 47],
};

const moods = {
  sun: [
    'A4 G4 F4 A4 C5 Bb4 A4 G4', 'E4 F4 A4 G4 F4 E4 D4 F4',
    'D4 A4 G4 F4 E4 G4 Bb4 A4', 'F4 G4 C5 Bb4 A4 G4 F4',
  ],
  low: [
    'F4 A4 G4 F4 E4 D4 A3 D4', 'D4 E4 F4 A4 G4 D4 C4 D4',
    'A3 E4 F4 G4 F4 C4 D4 E4', 'D4 F4 Bb4 A4 G4 F4 E4 D4',
  ],
  study: [
    'D4 G4 A4 Bb4 A4 E4 F4 A4', 'F4 C5 Bb4 A4 G4 E4 F4 A4',
    'E4 F4 G4 D5 C5 A4 G4 E4', 'G4 A4 C5 D5 C5 G4 A4 F4',
  ],
  deep: [
    'D4 F4 E4 A3 C4 D4 E4 F4', 'F4 E4 D4 C4 G3 A3 C4 D4',
    'D4 A3 C4 F4 E4 D4 A3 D4', 'F4 D4 G3 F3 A3 D4 E4 D4',
  ],
  resolve: [
    'F4 G4 C5 Bb4 A4 F4 G4 A4', 'Bb4 A4 F4 C5 Bb4 G4 F4 A4',
    'F4 C5 Bb4 A4 D5 C5 Bb4 A4', 'D4 F4 A4 G4 E4 A4 G4 F4',
  ],
};
const answers = [
  'D3 F3 A3 G3 F3 D3 A2 D3', 'A2 E3 F3 G3 F3 E3 D3 F3',
  'F3 Bb3 A3 G3 D3 E3 F3 D3', 'D3 A2 C3 D3 F3 E3 D3 A2',
  'F3 C3 D3 E3 A3 G3 F3 E3', 'D3 E3 G3 F3 E3 D3 C3 A2',
];
const theme = [
  [['A4', 1.6], ['C5', .4]], [['Bb4', .9], ['A4', .65], ['G4', .45]],
  [['F4', 1.2], ['A4', .8]], [['G4', .75], ['F4', .75], ['E4', .5]],
  [['D4', 1.1], ['F4', .9]], [['A4', 1.12], ['C5', .88]],
  [['Bb4', .92], ['A4', 1.08]], [['G4', 2]],
];
const plan = [
  ['S01','Fmaj9 Bbmaj7 C6 Fmaj9','sun','violin',null,0],
  ['S02','Dm9 Bbmaj7/D Gm7 Dm9','low','viola','cello',0],
  ['S03','Dm9 Gm7 Bbmaj7 Asus4','low','viola','cello',1],
  ['B01','Dm9','low',null,null,0],
  ['S04','Dm9 Gm7 Bbmaj7 A7sus4','low','viola','cello',2],
  ['S05','Bbmaj7 C6 Dm9 Fmaj9','sun','violin','cello',0],
  ['B02','Fmaj9','sun',null,null,0],
  ['S06','Fmaj9 C6 Bbmaj7 Fmaj9','sun','violin','cello',1],
  ['S07','Dm9 G6 Dm9 C6','study','viola','cello',0],
  ['S08','Dm9 G9 Bbmaj7 Dm9','study','violin','cello',1],
  ['S09','Dm9 G6 Bbmaj7 Dm9','study','viola','cello',2],
  ['B03','Dm9','low',null,null,0],
  ['S10','Dm9','low',null,null,0],
  ['B03b','Dm9','low',null,null,0],
  ['S11','Dm9 G6 Fmaj7 Dm9','study','violin','viola',0],
  ['S12','Dm9 G6 Bbmaj7 C6','study','violin','viola',1],
  ['S13','Dm9 Fmaj7 Gm7 Bbmaj7','study','violin','viola',2],
  ['B04','Bbmaj7','study',null,null,0],
  ['S14','Gm7 Bbmaj7 Dm9 Asus4','study','violin','viola',3],
  ['B05','Dm9','deep',null,null,0],
  ['S15','Dm9 Bbmaj7 Gm7 Dm9','deep','viola','cello',0],
  ['S16','Dm9 Gm7 Bbmaj7 Asus4','deep','viola','cello',1],
  ['S17','Dm9 Bbmaj7 Gm7 A7sus4','deep','cello','viola',2],
  ['S18','Dm9 Gm7 Bbmaj7 Dm9','deep','cello','viola',3],
  ['B06','Gm7 C9sus4','resolve',null,null,0],
  ['S19','Bbmaj7 F/A Gm7 C9sus4','resolve','violin','viola',0],
  ['S20','Bbmaj7 Fmaj7 Gm7 Fmaj9','resolve','violin','viola',1],
  ['S21','Fmaj7 Dm7 Bbmaj7 Csus4','low','viola','cello',2],
  ['S22','Dm9 Bbmaj7 Gm7 C9sus4','deep','viola','cello',3],
  ['B07','Dm9','low',null,null,0],
  ['S23','Dm9 Bbmaj7 Fmaj9 C6','low','cello','violin',0],
  ['S24','Dm9 Bbmaj7 Gm7 Fmaj9','sun','violin','cello',3],
  ['B08','Fmaj9','sun',null,null,0],
  ['S25','Fmaj9 Bbmaj7 Dm9 C6 Fmaj9 Dm9 Bbmaj7 Fmaj9','sun','violin','cello',0],
  ['S26','Fmaj9','sun',null,null,0],
];
const pivotTones = { B01:'D4', B02:'A3', B03:'A3', S11:'D4', B05:'A3', B06:'F4', B07:'F4', B08:'A3' };
const descriptor = {
  violin: { stem:'lead_strings', channels:[0,1], low:57, high:79, pan:54 },
  viola: { stem:'lead_strings', channels:[2,3], low:50, high:69, pan:75 },
  cello: { stem:'cello', channels:[0,1], low:38, high:62, pan:67 },
};
const weights = [1.45, .55, 1.08, .72, 1.46, .54, .76, 1.44];
const actOpenings = ['S01','B02','B03','B05','B06','B07'];
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const curve = x => (1 - Math.cos(Math.PI * clamp(x,0,1))) / 2;
const note = pitch => Note.midi(pitch);
const quantize = seconds => Math.round(seconds * ppq);
const controlValue = value => (value === 127 ? 1 : (value + .000001) / 127);

function mulberry32(state) {
  return () => {
    let value = state = (state + 0x6D2B79F5) | 0;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function tones(symbol) {
  const harmony = Chord.get(symbol);
  if (harmony.empty) throw new Error('无法解析和弦 ' + symbol);
  return { root: Note.chroma(harmony.tonic), keys: harmony.notes.map(Note.chroma) };
}

function nearby(pitches, target, min, max) {
  const available = [];
  for (let pitch=min; pitch<=max; pitch++) if (pitches.includes(pitch % 12)) available.push(pitch);
  if (!available.length) throw new Error('指定弦乐音域找不到和弦音');
  return available.reduce((best,pitch) => Math.abs(pitch-target)<Math.abs(best-target) ? pitch : best);
}

function melody(role, mood, variant) {
  const source = moods[mood][variant % 4].split(' ');
  if (role === 'violin') return source.map(note);
  if (role === 'viola') return source.map(pitch => {
    const midi = note(pitch);
    return midi >= 64 ? midi - 12 : midi;
  });
  return source.map(pitch => note(pitch) - (note(pitch) >= 65 ? 24 : 12));
}

function expression(position, apex, peak) {
  if (position <= apex) return 42 + (peak - 42) * curve(position / apex);
  return peak + (38 - peak) * curve((position - apex) / (1 - apex));
}

function compose(timeline) {
  const rng = mulberry32(seed);
  const starts = new Map(timeline.cues.map(cue => [cue.id,cue]));
  const pivots = Object.entries(pivotTones).map(([id,pitch]) => {
    if (!starts.has(id)) throw new Error('缺少跨幕节点 ' + id);
    const center = starts.get(id).startSec;
    return { cue:id, pitch, startSec:center - 1.4, cutSec:center, endSec:center + 1.4 };
  });
  const notes = [];
  const cc = new Map();
  const bend = new Map();
  const phrases = [];
  const addControl = (stem,channel,number,time,value) => {
    const key = stem + '/' + channel;
    if (!cc.has(key)) cc.set(key,new Map());
    cc.get(key).set(number + '/' + quantize(time),{ number,ticks:quantize(time),value:controlValue(clamp(Math.round(value),0,127)) });
  };
  const addBend = (stem, channel, time, cents) => {
    const key = stem + '/' + channel;
    if (!bend.has(key)) bend.set(key,new Map());
    bend.get(key).set(quantize(time),{ticks:quantize(time),value:cents / 200});
  };
  const add = (stem,channel,pitch,start,end,velocity) => {
    if (start < 0 || end > timeline.totalDurationSec + .001 || end <= start) throw new Error('弦乐音符越过母带时间轴');
    const item = {stem,channel,pitch,start,end,velocity:Math.round(velocity)};
    notes.push(item);
    return item;
  };
  const accent = time => {
    const pivot = pivots.find(item => time >= item.startSec && time < item.endSec);
    return pivot ? .89 + .11 * curve(Math.abs(time-pivot.cutSec)/1.4) : 1;
  };

  function phrase(role,pitches,durations,start,end,settings={}) {
    const {stem,channels,low,high} = descriptor[role];
    const {level=68, peak=94, breath=.22, cue, grace=false} = settings;
    const weightsTotal = durations.reduce((sum,x)=>sum+x,0);
    const lifetime = end - start;
    let elapsed = 0;
    const onsets = durations.map((weight,index) => {
      const at=start + elapsed / weightsTotal * (lifetime - breath);
      elapsed+=weight;
      return index ? at + (rng()-.5)*Math.min(.012,lifetime*.01) : at;
    });
    const signed = pitches.map((pitch,index) => {
      const planned = pitch;
      while (pitch < low) pitch+=12;
      while (pitch > high) pitch-=12;
      const overlap = .035 + .030*rng();
      const stop = index+1 < onsets.length ? onsets[index+1]+overlap : end-breath;
      const rise = expression((onsets[index]-start)/lifetime,.57,peak);
      const lift = (rise-42)/12;
      const item = add(stem,channels[index%2],pitch,onsets[index],stop,level+lift+(rng()-.5)*4);
      item.role = role;
      item.cue = cue;
      if (grace && index && durations[index] <= .55) item.grace = true;
      // All pitches in a singing voice stay in the written instrument register.
      if (!Number.isInteger(planned)) throw new Error('无效的弦乐音高 ' + cue);
      return item;
    });
    phrases.push({ role, cue, start, end, bars:4, notes:signed });
    const apex = clamp((signed.reduce((highest,item)=> item.pitch>highest.pitch ? item : highest).start-start)/lifetime,.44,.68);
    const activeUntil = end-breath;
    for (const t of grid(start,activeUntil,.04)) {
      const near = signed.slice(1).reduce((amount,hit) => {
        const delta = t-hit.start;
        return Math.abs(delta)<.065 ? amount+4*Math.sin(Math.PI*delta/.065)*(1-Math.abs(delta)/.065) : amount;
      },0);
      const value = expression((t-start)/(activeUntil-start),apex,peak)*accent(t)+clamp(near,-4,4);
      channels.forEach(channel=>addControl(stem,channel,11,t,value));
    }
    for (const hit of signed) {
      const length = hit.end-hit.start;
      for (const t of grid(hit.start,hit.end,.04)) {
        const age = t-hit.start;
        const remaining = hit.end-t;
        const depth = length < .75 ? 11 : remaining < .20 ? 18+(52-18)*curve(remaining/.20)
          : 11+(52-11)*curve((age-.18)/.37);
        addControl(stem,hit.channel,1,t,depth);
      }
      if (length >= .75) addControl(stem,hit.channel,1,hit.end,18);
    }
    return signed;
  }

  function pad(symbol, start, end, cue, voices, index) {
    const chord = tones(symbol);
    const serious = ['S17','S18'].includes(cue);
    const floor = serious ? 45 : 48;
    const targets = serious ? [48,57] : cue === 'S10' ? [57] : [56,64];
    for (let channel=0;channel<voices;channel++) {
      const pitch = nearby(channel ? chord.keys : (serious ? [chord.root] : chord.keys), targets[channel], floor,channel ? 74 : 59);
      const from = start + (channel ? Math.min(.10,(end-start)*.06) : 0);
      const to = end - Math.min(.04,(end-start)*.035);
      const level = serious ? 63 : 55+(index%3);
      add('ensemble',channel,pitch,from,to,level);
      for (const t of grid(from,to,.04)) {
        const p = (t-from)/(to-from);
        const base = cue === 'S10' ? 41 : 47;
        const peak = serious ? 95 : cue === 'S26' ? 72 : 74+(index%4)*3;
        addControl('ensemble',channel,11,t,(base+(peak-base)*Math.sin(Math.PI*p)**1.14)*accent(t));
      }
    }
  }

  for (const [id,chords,mood,front,back,variant] of plan) {
    const cue = starts.get(id);
    if (!cue) throw new Error('配器缺少节点 ' + id);
    const a = cue.startSec;
    const b = cue.endSec;
    const duration = b-a;
    const symbols = chords.split(' ');
    const bridge = id.startsWith('B');
    const count = bridge || !front ? 1 : id === 'S25' ? 2 : Math.max(1,Math.round(duration/11));
    const barCount = count * 4;
    const voices = id === 'S06' ? 0 : id === 'S10' || bridge ? 1 : 2;
    const padCount = id === 'S26' || id === 'S10' ? 1 : Math.min(symbols.length,count*2);
    for (let i=0;i<padCount;i++) {
      const symbol = symbols[Math.floor(i*symbols.length/padCount)];
      pad(symbol,a+duration*i/padCount,a+duration*(i+1)/padCount,id,voices,i+variant);
    }

    if (id === 'S01' || id === 'S25') {
      const bars = id === 'S01' ? theme.slice(0,4) : theme;
      for (let i=0;i<bars.length;i+=4) {
        const slice = bars.slice(i,i+4).flat();
        const from = a+duration*i/bars.length;
        const to = a+duration*(i+4)/bars.length;
        phrase('violin',slice.map(([pitch])=>note(pitch)),slice.map(([,length])=>length),
          from,to,{cue:id,level:id==='S25'?76:73,peak:id==='S25'?102:96,grace:true});
        if (id === 'S25') {
          const octaves = slice.map(([pitch],index)=>note(pitch)-12-(index%5===2 ? 12 : 0));
          phrase('cello',octaves,slice.map(([,length])=>length),from+.10,to,
            {cue:id,level:65,peak:94,breath:.24});
        }
      }
    } else if (id === 'S26') {
      phrase('violin',[note('A4')],[1],a,b,{cue:id,level:64,peak:90,breath:.22});
    } else if (id === 'B06') {
      phrase('cello',[note('G2'),note('D3')],[1,1],a,b,{cue:id,level:65,peak:91,breath:.18});
    } else if (front) {
      for (let i=0;i<count;i++) {
        const from=a+duration*i/count;
        const to=a+duration*(i+1)/count;
        const heavy = id === 'S17' || id === 'S18';
        const choice=variant+i;
        const lead = melody(front,mood,choice);
        if (id === 'S06' && i === 0) lead.splice(0,5,...['A4','C5','Bb4','A4','G4'].map(note));
        const phraseWeights = weights.map((value,index)=> index===0 && choice%2 ? value+.24 : value);
        phrase(front,lead,phraseWeights,from,to,{cue:id,level:heavy?81:64+(variant%3)*3,peak:heavy?102:90+(choice%5)*2,grace:true});
        if (back) {
          const answer = back === 'cello' ? answers[choice%answers.length].split(' ').map(note)
            : melody(back,mood,choice+1);
          phrase(back,answer,[.72,1.10,.75,1.50,.52,1.29,.70,1.42],from+Math.min(.22,(to-from)*.05),to,
            {cue:id,level:heavy?68:id==='S06'?61:57,peak:heavy?95:88+(choice%4)*2,breath:.28});
        }
        if (['S11','S12','S13','S14'].includes(id)) {
          phrase('cello',answers[(choice+2)%answers.length].split(' ').map(note),
            [1.60,.60,1,.76,1.35,.60,.90,1.19],from+Math.min(.15,(to-from)*.05),to,
            {cue:id,level:['S13','S14'].includes(id)?65:60,peak:90,breath:.25});
        }
      }
    }

    const sprinkle = (stem, channel, pitch, offset, length, velocity) => {
      const at = a+duration*offset;
      add(stem,channel,note(pitch),at,Math.min(b-.02,at+length),velocity);
    };
    if (id === 'S01') {
      sprinkle('harp_piano',0,'F4',.11,1.2,43);
      sprinkle('harp_piano',0,'A4',.69,1.0,40);
    }
    if (id === 'S05') {
      ['Bb3','F4','A4','C5','D5','F5'].forEach((pitch,i)=>sprinkle('harp_piano',0,pitch,.12+.045*i,1.1,44-i%3));
    }
    if (['S19','S20','S25'].includes(id)) {
      ['F4','C5','A4'].forEach((pitch,i)=>sprinkle('harp_piano',0,pitch,.13+.29*i,.84,40+i));
    }
    if (['S05','S19','S22','S25'].includes(id)) {
      const chord = id==='S22'?['Bb3','F4']:['F3','C4'];
      chord.forEach((pitch,i)=>sprinkle('harp_piano',1,pitch,.76+i*.004,1.48,35));
    }
    if (['S11','S12','S13','S14'].includes(id)) {
      const offsets=id==='S12'?[.12,.30,.35,.60,.80]:id==='S13'?[.21,.55,.82]:[.29,.70];
      offsets.forEach((offset,index)=>sprinkle('pizz_pulse',0,['D4','A3','F4','C4'][index%4],offset,.16,43+index%3));
    }
    if (['S02','S03','S04','S17'].includes(id)) {
      const spacing = id === 'S17' ? 1.56 : 1.88;
      for (let time=a+.37; time+.28<b-.1; time+=spacing) {
        add('pizz_pulse',1,note('D2'),time,time+.12,id==='S17'?40:34);
        add('pizz_pulse',1,note('D2'),time+.22,time+.31,id==='S17'?33:28);
      }
    }
    cue.score = { bars:!front?0:barCount, harmony:symbols };
  }

  for (const pivot of pivots) {
    add('ensemble',2,note(pivot.pitch),pivot.startSec,pivot.endSec,60);
    for (const t of grid(pivot.startSec,pivot.endSec,.04)) {
      const p = (t - pivot.startSec) / (pivot.endSec - pivot.startSec);
      addControl('ensemble',2,11,t,43+35*Math.sin(Math.PI*p)**1.12);
    }
  }

  // Use the alternate solo channel so the preceding overlap keeps its own intonation.
  const glides = [];
  const cuts = actOpenings.map(id=>starts.get(id).startSec).concat(timeline.totalDurationSec);
  for (let act=0;act<6;act++) {
    const candidates = phrases.filter(item=>item.start>=cuts[act] && item.start<cuts[act+1]).flatMap(item=>
      item.notes.slice(1).map((next,i)=>({prev:item.notes[i],next,delta:next.pitch-item.notes[i].pitch})))
      .filter(({prev,next,delta})=>next.start-prev.start>.22 && [5,7].includes(Math.abs(delta)));
    const sorted = candidates.sort((a,b)=>{
      const priority = item=>item.next.role==='violin' ? 2 : item.next.role==='cello' ? 1 : 0;
      return priority(b)-priority(a) || b.next.end-b.next.start-(a.next.end-a.next.start);
    });
    const chosen = [];
    for (const candidate of sorted) {
      if (chosen.some(item=>Math.abs(item.next.start-candidate.next.start)<.85)) continue;
      chosen.push(candidate);
      if (chosen.length === (act===3 || act===5 ? 3 : 2)) break;
    }
    if (chosen.length < 2) throw new Error('第 '+(act+1)+' 幕缺少两处四/五度装饰滑音');
    for (const {next,delta} of chosen) {
      const cents=delta>0?-35:30;
      const start = next.start-.060;
      const end = next.start+.026;
      for (const t of grid(start,end,.008)) addBend(next.stem,next.channel,t,cents*(1-curve((t-start)/(end-start))));
      glides.push({ act:act+1,cue:next.cue,role:next.role,cents,startSec:start,onsetSec:next.start,endSec:end });
    }
  }

  const pans = { lead_strings:[54,54,75,75], cello:[67,67], ensemble:[49,79,63], harp_piano:[74,60], pizz_pulse:[61,64] };
  for (const [stem,parts] of Object.entries(programs)) {
    for (const channel of parts.keys()) {
      addControl(stem,channel,10,0,pans[stem][channel]);
      if (stem === 'harp_piano' && channel===1) addControl(stem,channel,7,0,32);
      addControl(stem,channel,123,timeline.totalDurationSec,0);
    }
  }
  return {notes,cc,bend,pivots,phrases,glides};
}

function grid(start,end,step) {
  const ticks = Array.from({length:Math.ceil((end-start)/step)},(_,i)=>start+i*step);
  return ticks.concat(end);
}

function encode(stem, score, timeline) {
  const midi = new Midi();
  midi.header.fromJSON({ name:'Lyrical Rice-Paper Theme', ppq, tempos:[{ticks:0,bpm:60}], keySignatures:[],
    timeSignatures:[{ticks:0,timeSignature:[4,4]}],
    meta:timeline.cues.map(cue=>({type:'marker',text:cue.id,ticks:quantize(cue.startSec)})),
  });
  for (const [channel,program] of programs[stem].entries()) {
    const track = midi.addTrack();
    track.name = stem + ' GM ' + program;
    track.channel = channel;
    track.instrument.number = program;
    for (const hit of score.notes.filter(hit=>hit.stem===stem && hit.channel===channel)) {
      const ticks=quantize(hit.start);
      track.addNote({midi:hit.pitch,ticks,durationTicks:Math.max(1,quantize(hit.end)-ticks),velocity:controlValue(clamp(hit.velocity,1,126))});
    }
    const key=stem+'/'+channel;
    for (const cc of score.cc.get(key).values()) track.addCC(cc);
    for (const bend of score.bend.get(key)?.values() ?? []) track.addPitchBend(bend);
  }
  return midi.toArray();
}

function verify(score, files, timeline) {
  const decoded = Object.fromEntries(Object.entries(files).map(([stem,bytes])=>[stem,new Midi(bytes)]));
  const math = notes=>notes.flatMap(note=>[[note.time,1],[note.time+note.duration,-1]]).sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const max = events=>{let active=0,maximum=0; for(const [,change] of events) {active+=change; maximum=Math.max(maximum,active);} return maximum;};
  const info = {};
  let maxCueMarkerErrorSec=0;
  for (const [stem,midi] of Object.entries(decoded)) {
    const tracks = midi.tracks.filter(track=>track.notes.length);
    if (tracks.length!==programs[stem].length || tracks.some((track,index)=>track.instrument.number!==programs[stem][index])) {
      throw new Error('MIDI 音色或声部不完整 ' + stem);
    }
    info[stem]={notes:tracks.reduce((sum,track)=>sum+track.notes.length,0),programs:tracks.map(track=>track.instrument.number)};
    midi.header.meta.filter(event=>event.type==='marker').forEach((marker,index)=>{
      if (marker.text!==timeline.cues[index].id) throw new Error('MIDI 分镜顺序无效');
      maxCueMarkerErrorSec=Math.max(maxCueMarkerErrorSec,Math.abs(midi.header.ticksToSeconds(marker.ticks)-timeline.cues[index].startSec));
    });
  }
  const overlaps = score.phrases.flatMap(phrase=>phrase.notes.slice(1).map((hit,index)=>phrase.notes[index].end-hit.start));
  if (overlaps.some(overlap=>overlap<.03499 || overlap>.06501)) throw new Error('独奏弓弦连奏重叠超限');
  const maxSimultaneousStrings = max(math(decoded.ensemble.tracks.flatMap(track=>track.notes)));
  if (maxSimultaneousStrings>3 || maxCueMarkerErrorSec>.01) throw new Error('弦乐群声部或时间轴校验异常');
  const stemEvents = Object.entries(decoded).flatMap(([stem,midi])=>math(midi.tracks.flatMap(track=>track.notes))
    .map(([time,delta])=>({stem,time,delta}))).sort((a,b)=>a.time-b.time||a.delta-b.delta);
  const stemsActive = new Map();
  let maxSimultaneousStems=0;
  for (const event of stemEvents) {
    const count=(stemsActive.get(event.stem)??0)+event.delta;
    if (count) stemsActive.set(event.stem,count);
    else stemsActive.delete(event.stem);
    maxSimultaneousStems=Math.max(maxSimultaneousStems,stemsActive.size);
  }
  return {stems:info,maxSimultaneousStrings,maxSimultaneousStems,maxCueMarkerErrorSec,maxAnchorErrorSec:maxCueMarkerErrorSec,
    overlapMs:[1000*Math.min(...overlaps),1000*Math.max(...overlaps)],phraseCount:score.phrases.length};
}

export async function composeStoryMidi(timeline,{stemsDir=path.join(audioDir,'stems')}={}) {
  const clock={...timeline,cues:timeline.cues.map(cue=>({...cue}))};
  const score=compose(clock);
  const files=Object.fromEntries(Object.keys(programs).map(stem=>[stem,encode(stem,score,clock)]));
  const verified=verify(score,files,clock);
  const report={ seed,timelineSignature:timeline.signature,totalDurationSec:timeline.totalDurationSec,...verified,
    pivots:score.pivots,glides:score.glides,cues:clock.cues.map(({id,startSec,endSec,score})=>({id,startSec,endSec,...score})) };
  await mkdir(stemsDir,{recursive:true});
  await Promise.all([...Object.entries(files).map(([stem,bytes])=>writeFile(path.join(stemsDir,'stem_'+stem+'.mid'),bytes)),
    writeFile(path.join(stemsDir,'score_report.json'),JSON.stringify(report,null,2)+'\n')]);
  console.log('弓弦编曲 PASS · '+score.notes.length+' 音符 · '+verified.phraseCount+' 个歌唱乐句 · '+score.pivots.length+' 处共享锚音 · '+score.glides.length+' 处微滑音');
  return report;
}

if (process.argv[1] && import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  try { await composeStoryMidi(await loadStoryAudioTimeline()); }
  catch (error) { console.error(error.stack ?? error.message); process.exitCode=1; }
}
