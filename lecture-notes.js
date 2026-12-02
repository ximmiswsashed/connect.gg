const stopWords = new Set(('and are but for had has how its not now off one out our the too two was who yes yet you about above after again also always another away because before being below between both came come could does done down during each even ever every first from going good have here into just know last like look made make many means more most much must need next only other over really remember said same should some take tell than that their them then there these they thing think this those through time today took upon used very want were what when where which while will with work would your talking lecture important something').split(' '));
const definition = /^(.{2,72}?)\s+(?:is defined as|refers to|are defined as|means|is a|is an|is the|are the)\s+(.{12,})$/i;
const reminder = /\b(?:on (?:the |your |this )?(?:test|quiz|exam)|due (?:on |by |tomorrow)|for homework|make sure you (?:know|remember|review)|you (?:will|need to) (?:know|remember|review))\b/i;
const transition = /^(?:(?:now|next)[, ]+)?(?:let(?:'|’)s (?:move on|switch|turn)|moving on|turning to|next topic|now (?:we(?:'|’)ll|we will|we(?:'|’)re going to) (?:cover|discuss|look at))/i;
const segmenter = new Intl.Segmenter('en', {granularity:'sentence'});

function terms(text) {
  return [...(text.match(/\b[A-Z][A-Z0-9]{1,}\b|\b[a-zA-Z][a-zA-Z-]{2,}\b|\b\d+(?:\.\d+)?[a-z]?\b/g)||[])]
    .map(word=>word.toLowerCase()).filter(word=>!stopWords.has(word));
}

function similarity(a,b) {
  const shared = [...a].filter(word=>b.has(word)).length;
  return shared / (a.size+b.size-shared || 1);
}

function sentenceRows(parts) {
  const rows=[];
  for (const part of parts) {
    for (const chunk of part.chunks?.length ? part.chunks : [part]) {
      for (const {segment} of segmenter.segment(chunk.text)) {
        const text=segment.trim().replace(/\s+/g,' ');
        const words=new Set(terms(text));
        if (words.size<2) continue;
        // Whisper can repeat previous lines over gaps in the audio.
        if (rows.slice(-6).some(row=>row.text.toLowerCase()===text.toLowerCase())) continue;
        rows.push({start:chunk.start,text,words});
      }
    }
  }
  return rows;
}

function topicGroups(rows) {
  const groups=[];
  let current=[];
  for (const row of rows) {
    const span=row.start-(current[0]?.start ?? row.start);
    const previous=new Set(current.slice(-5).flatMap(item=>[...item.words]));
    const pause=row.start-(current.at(-1)?.start ?? row.start);
    if (current.length && (span>=185 ||
        (span>=18 && transition.test(row.text)) ||
        (span>=45 && pause>=35) ||
        (span>=75 && current.length>=8 && similarity(previous,row.words)===0))) {
      groups.push(current); current=[];
    }
    current.push(row);
  }
  if(current.length)groups.push(current);
  return groups;
}

function chapter(rows) {
  const counts=new Map();
  const names=new Map();
  for(const row of rows) {
    for(const term of row.words) counts.set(term,(counts.get(term)||0)+1);
    for(const [term] of row.text.matchAll(/\b[A-Z][A-Z0-9]{1,}\b/g)) names.set(term.toLowerCase(),term);
  }
  const ranked=rows.map((row,index)=>{
    const coverage=[...row.words].reduce((sum,word)=>sum+Math.log2(1+counts.get(word)),0);
    const score=coverage/Math.sqrt(row.words.size) + (definition.test(row.text)?2.5:0) +
      (reminder.test(row.text)?2:0) - (transition.test(row.text)?2:0);
    return {...row,index,score};
  }).sort((a,b)=>b.score-a.score);
  const selected=[];
  for(const row of ranked) {
    if(selected.every(other=>similarity(row.words,other.words)<0.56))selected.push(row);
    if(selected.length===5)break;
  }
  const headingTerms=[...counts.keys()].filter(term=>/^[a-z]/.test(term) && !['example','different','things','points'].includes(term))
    .sort((a,b)=>counts.get(b)-counts.get(a));
  return {
    start:rows[0].start,
    title:headingTerms.slice(0,3).map(word=>names.get(word)||word).join(' · ') || 'Key points',
    highlight:{start:selected[0].start,text:selected[0].text},
    points:selected.sort((a,b)=>a.index-b.index).map(({start,text})=>({start,text})),
  };
}

export function createStudyNotes(parts) {
  const rows=sentenceRows(parts);
  const sections=topicGroups(rows).map(chapter);
  const concepts=[];
  for(const row of rows) {
    const match=row.text.match(definition);
    if(!match || /^(?:that|this|it|there|here|what|he|she|we|you|they)\b/i.test(match[1]))continue;
    const [,term,meaning]=match;
    if(terms(term).length>6 || concepts.some(item=>item.term.toLowerCase()===term.toLowerCase()))continue;
    concepts.push({term,meaning,start:row.start});
  }
  return {
    sections,
    highlights:sections.length<=6 ? sections.map(section=>section.highlight)
      : Array.from({length:6},(_,i)=>sections[Math.round(i*(sections.length-1)/5)].highlight),
    concepts,
    reminders:rows.filter(row=>reminder.test(row.text)).map(({start,text})=>({start,text})),
  };
}
