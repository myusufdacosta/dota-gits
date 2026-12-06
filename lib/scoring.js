// Shared pure scoring/math logic — used by both index.html (loaded as a
// plain classic <script> before the main inline script, so these become
// ordinary top-level bindings in the same page scope) and the test suite
// (loaded via require() under Node). No DOM, no fetch, no mutable globals —
// everything here takes its data as arguments, which is what makes it
// actually unit-testable.

const POSITION_META = {
  1:{label:'Carry',      short:'P1', cls:'role-p1'},
  2:{label:'Mid',        short:'P2', cls:'role-p2'},
  3:{label:'Offlane',    short:'P3', cls:'role-p3'},
  4:{label:'Soft Sup',   short:'P4', cls:'role-p4'},
  5:{label:'Hard Sup',   short:'P5', cls:'role-p5'},
};

// weights per position across derived rate stats. deaths is inverted (fewer=better) automatically.
const WEIGHTS = {
  1:{ lh10:0.30, gpm:0.22, dmg10:0.18, deaths10:0.15, kills10:0.15 },
  2:{ gpm:0.20, xpm:0.16, dmg10:0.22, kp:0.24, deaths10:0.18 },
  3:{ kp:0.30, assists10:0.24, dmg10:0.20, net_worth:0.14, deaths10:0.12 },
  4:{ assists10:0.32, wards10:0.26, kp:0.24, heal10:0.18 },
  5:{ assists10:0.32, wards10:0.34, heal10:0.16, kp:0.18 },
};

function mean(arr){ return arr.length ? arr.reduce((a,b)=>a+b,0)/arr.length : 0; }
function stdev(arr,m){ if(arr.length<2) return 0; const v = mean(arr.map(x=>(x-m)*(x-m))); return Math.sqrt(v); }

/* Rough "typical position" hint per hero, from Valve's own hero role tags.
   1 = pure carry tendency, 5 = pure support tendency, 3 = no strong signal.
   heroMeta: { [hero_id]: { roles: string[] } } */
function heroPositionHint(heroMeta, heroId){
  const h = heroMeta[heroId];
  if(!h || !Array.isArray(h.roles)) return 3;
  const roles = h.roles;
  const hasCarry = roles.includes('Carry');
  const hasSupport = roles.includes('Support');
  const hasInitOrDisable = roles.includes('Initiator') || roles.includes('Disabler');
  const hasNuker = roles.includes('Nuker');
  if(hasCarry && !hasSupport) return 1.3;
  if(hasSupport && !hasCarry) return 4.6;
  if(hasSupport && hasCarry) return 3; // flexible heroes, no strong pull
  if(hasInitOrDisable) return 3.1;
  if(hasNuker) return 2.4;
  return 3;
}

// OpenDota's own lane_role (1=Safe, 2=Mid, 3=Off, 4=Jungle) only tells you
// which lane a player spent time in — it can't distinguish the carry from
// the support sharing that same lane (both read "Safe"), so it's no help
// resolving that specific ambiguity. What it CAN catch cleanly is jungling,
// which net worth + hero role has no equivalent signal for at all — a
// jungling player is nudged toward the support end, since in pub/Turbo play
// jungling is overwhelmingly a support farming pattern rather than a core one.
function laneRoleHint(lane_role){
  if(lane_role === 4) return 4.2; // Jungle
  return 3; // Safe/Mid/Off/unknown — genuinely no disambiguating signal here
}

/* Positions from the lanes OpenDota detected in a parsed match.
   lane_role: 1 safe, 2 mid, 3 off, 4 jungle; is_roaming overrides the lane.
   The lane decides the role (mid = P2, safe lane = P1 + P5, off lane =
   P3 + P4); within a lane, whoever farmed more early is the core. Every
   one of the 120 ways to give the team positions 1-5 is scored and the
   cheapest wins, which also handles odd layouts (trilanes, jungle, roams)
   without special cases. Cost is lane mismatch, plus a small farm term
   that only separates the core from the support sharing a lane.

   team: [{ lane_role, is_roaming, farm }]  (farm: higher = more early farm)
   Returns positions aligned with team, or null if any lane_role is missing
   (unparsed match: the caller falls back to net worth). */
const LANE_POSITION_COST = {
  //   P1   P2   P3   P4   P5
  1:    [0,   3,   2,   1,   0  ], // safe lane: carry or hard support
  2:    [2,   0,   2,   2,   3  ], // mid
  3:    [2,   3,   0,   0,   1  ], // off lane: offlaner or soft support
  4:    [1.5, 3,   1,   0.5, 1  ], // jungle: usually a support or a farming core
  roam: [3,   3,   3,   0,   0.3], // roaming: support
};
const LANE_FARM_WEIGHT = 0.25;

function assignLanePositions(team){
  if(!Array.isArray(team) || team.length !== 5) return null;
  if(team.some(p => p.lane_role == null || !LANE_POSITION_COST[p.lane_role])) return null;

  // farm rank 1 = most early farm on the team
  const order = team.map((p,i)=>i).sort((a,b)=>(team[b].farm||0)-(team[a].farm||0) || a-b);
  const farmRank = new Array(5);
  order.forEach((idx,r)=>{ farmRank[idx] = r+1; });

  const costOf = (i, pos) => {
    const p = team[i];
    const row = p.is_roaming ? LANE_POSITION_COST.roam : LANE_POSITION_COST[p.lane_role];
    return row[pos-1] + LANE_FARM_WEIGHT * Math.abs(farmRank[i] - pos);
  };

  let best = null, bestCost = Infinity;
  const used = [false,false,false,false,false];
  const cur = [];
  (function search(i, cost){
    if(cost >= bestCost) return;
    if(i === 5){ bestCost = cost; best = cur.slice(); return; }
    for(let pos=1; pos<=5; pos++){
      if(used[pos-1]) continue;
      used[pos-1] = true; cur.push(pos);
      search(i+1, cost + costOf(i, pos));
      used[pos-1] = false; cur.pop();
    }
  })(0, 0);
  return best;
}

// Interpolates where `value` falls within an OpenDota benchmark curve
// (array of {percentile: 0-1, value}), returning an estimated 0-100 percentile.
function benchmarkPercentile(curve, value){
  if(!Array.isArray(curve) || !curve.length || value==null || isNaN(value)) return null;
  const pts = [...curve].sort((a,b)=>a.value-b.value);
  if(value<=pts[0].value) return pts[0].percentile*100*0.5;
  const last = pts[pts.length-1];
  if(value>=last.value) return last.percentile*100 + (100-last.percentile*100)*0.5;
  for(let i=0;i<pts.length-1;i++){
    const a=pts[i], b=pts[i+1];
    if(value>=a.value && value<=b.value){
      const frac = (b.value-a.value)>0 ? (value-a.value)/(b.value-a.value) : 0;
      return (a.percentile + frac*(b.percentile-a.percentile))*100;
    }
  }
  return 50;
}

// Valve's own game constants define an exact 2x multiplier for gold and XP
// gain in Turbo Mode ("turbo mode factor" = 2 — doubles all gold and XP
// sources). OpenDota's hero benchmarks are built predominantly from non-Turbo
// play, so comparing raw Turbo GPM/XPM against them would systematically
// read as inflated. Dividing by that known, official factor first equates a
// Turbo performance to its All Pick-equivalent before benchmarking. Hero
// damage has no equivalent official multiplier (it's a combat stat, not part
// of the economy system), so it's left uncorrected.
const TURBO_ECONOMY_FACTOR = 2;

// Blends GPM / XPM / hero-damage-per-min percentiles for one game into a
// single estimated skill percentile for that performance.
// heroBenchmarks: { [hero_id]: { gold_per_min: [...], xp_per_min: [...], hero_damage_per_min: [...] } }
function instanceSkillPercentile(heroBenchmarks, inst){
  const bench = heroBenchmarks[inst.hero_id];
  if(!bench) return null;
  const durMin = Math.max(inst.duration/60, 1);
  const vals = [];
  const gpmP = benchmarkPercentile(bench.gold_per_min, inst.gpm/TURBO_ECONOMY_FACTOR);
  const xpmP = benchmarkPercentile(bench.xp_per_min, inst.xpm/TURBO_ECONOMY_FACTOR);
  const dmgP = benchmarkPercentile(bench.hero_damage_per_min, inst.hero_damage/durMin);
  [gpmP, xpmP, dmgP].forEach(v=>{ if(v!=null) vals.push(v); });
  return vals.length ? mean(vals) : null;
}

// Valve's published rank-distribution bands (2026 season), used to translate
// a percentile into a medal + star.
const MEDAL_BANDS = [
  {name:'Herald',   lo:0,     hi:7.34},
  {name:'Guardian', lo:7.34,  hi:23.02},
  {name:'Crusader', lo:23.02, hi:45.51},
  {name:'Archon',   lo:45.51, hi:68.26},
  {name:'Legend',   lo:68.26, hi:84.57},
  {name:'Ancient',  lo:84.57, hi:93.51},
  {name:'Divine',   lo:93.51, hi:98.09},
  {name:'Immortal', lo:98.09, hi:100.01},
];
function percentileToMedal(pct){
  pct = Math.max(0, Math.min(99.98, pct));
  const band = MEDAL_BANDS.find(b=>pct>=b.lo && pct<b.hi) || MEDAL_BANDS[MEDAL_BANDS.length-1];
  if(band.name==='Immortal') return {medal:'Immortal', star:null, label:'Immortal'};
  const frac = (pct-band.lo)/(band.hi-band.lo);
  const star = Math.min(5, Math.max(1, Math.ceil(frac*5)));
  return {medal:band.name, star, label:`${band.name} ${star}`};
}

// Decodes OpenDota's real rank_tier (Valve's actual calibrated medal — tens
// digit = medal 1-8, ones digit = star 1-5) into the same percentile scale
// used everywhere else, so it can be directly compared with our Turbo-based
// estimate.
function rankTierToPercentile(rank_tier, leaderboard_rank){
  if(!rank_tier) return null;
  const medalIdx = Math.floor(rank_tier/10) - 1; // 0=Herald..7=Immortal
  const star = rank_tier % 10;
  const band = MEDAL_BANDS[medalIdx];
  if(!band) return null;
  if(band.name==='Immortal'){
    if(leaderboard_rank){
      const frac = Math.max(0, 1 - Math.min(leaderboard_rank,10000)/10000);
      return band.lo + frac*(100-band.lo);
    }
    return (band.lo+100)/2;
  }
  const frac = star>0 ? (star-0.5)/5 : 0.5;
  return band.lo + frac*(band.hi-band.lo);
}
function rankTierToLabel(rank_tier){
  if(!rank_tier) return null;
  const medalIdx = Math.floor(rank_tier/10) - 1;
  const star = rank_tier % 10;
  const band = MEDAL_BANDS[medalIdx];
  if(!band) return null;
  return band.name==='Immortal' ? 'Immortal' : `${band.name} ${star}`;
}

// Splits a game into laning/mid/late thirds by that game's own duration, and
// computes GPM/XPM/last-hits-per-min for each third from OpenDota's per-minute
// snapshot arrays (only present on parsed matches — null otherwise).
function computePhaseStats(durationSec, goldT, xpT, lhT){
  if(!Array.isArray(goldT) || !Array.isArray(xpT) || !goldT.length || !xpT.length) return null;
  const durMin = Math.floor(durationSec/60);
  if(durMin < 9) return null; // too short to meaningfully split into three phases
  const t1 = Math.max(1, Math.round(durMin/3));
  const t2 = Math.max(t1+1, Math.round(durMin*2/3));
  const at = (arr,i)=> arr.length ? (arr[Math.min(Math.max(i,0), arr.length-1)] ?? arr[arr.length-1]) : 0;
  function slice(startMin, endMin){
    const mins = Math.max(endMin-startMin, 1);
    const gpm = (at(goldT,endMin)-at(goldT,startMin))/mins;
    const xpm = (at(xpT,endMin)-at(xpT,startMin))/mins;
    const lhPerMin = lhT && lhT.length ? (at(lhT,endMin)-at(lhT,startMin))/mins : null;
    return {gpm, xpm, lhPerMin};
  }
  return { laning: slice(0,t1), mid: slice(t1,t2), late: slice(t2,durMin) };
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    POSITION_META, WEIGHTS, MEDAL_BANDS, TURBO_ECONOMY_FACTOR,
    mean, stdev, heroPositionHint, laneRoleHint, benchmarkPercentile, instanceSkillPercentile,
    percentileToMedal, rankTierToPercentile, rankTierToLabel, computePhaseStats,
    assignLanePositions, LANE_POSITION_COST,
  };
}
